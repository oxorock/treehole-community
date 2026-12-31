import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { performance } from 'node:perf_hooks'
import { WebSocket, WebSocketServer } from 'ws'
import { liveChannel } from '../server/live.js'
import { openDatabase } from '../server/sqlite.js'

const receiverCount = Number(process.env.RECEIVERS ?? 1000)
const repeats = Number(process.env.REPEATS ?? 3)
assert.ok(Number.isSafeInteger(receiverCount) && receiverCount >= 2, 'RECEIVERS must be at least 2')
assert.ok(Number.isSafeInteger(repeats) && repeats > 0, 'REPEATS must be a positive integer')
const community = 31
const expires = Date.now() + 60 * 60_000
const database = openDatabase(':memory:')
const sockets = new Set()
const tagged = (tag) => [...sockets].filter((ws) => ws.tags?.includes(tag))
const channel = liveChannel(database, tagged, (ws) => ws.attachment)
const http = createServer((_request, response) => {
  response.writeHead(404)
  response.end()
})
const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 })
let port
let clients = []
const arrivals = new Map()

http.on('upgrade', (request, socket, head) => {
  const origin = request.headers.origin
  const protocol = request.headers['sec-websocket-protocol']
  if (
    request.method !== 'GET' ||
    request.url !== '/api/communities/' + community + '/live' ||
    origin !== 'http://127.0.0.1:' + port ||
    protocol !== 'treehole.synthetic'
  ) {
    socket.destroy()
    return
  }
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request))
})

wss.on('connection', (ws, request) => {
  const user = Number(request.headers['x-synthetic-user'])
  sockets.add(ws)
  channel.attach(ws, { community, key: 'synthetic-' + user, user, expires }, (socket, tags, attachment) => {
    socket.tags = tags
    socket.attachment = attachment
  })
  ws.once('close', () => sockets.delete(ws))
})

function percentile(values, fraction) {
  return values[Math.min(values.length - 1, Math.ceil(values.length * fraction) - 1)]
}

async function waitFor(predicate, label) {
  const deadline = performance.now() + 30_000
  while (!predicate()) {
    assert.ok(performance.now() < deadline, 'timed out waiting for ' + label)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function broadcast(event, sender) {
  const expected = event.type === 'thread' ? receiverCount - 1 : receiverCount
  const received = new Map()
  arrivals.set(event.id, received)
  const start = performance.now()
  channel.publish(community, sender, event)
  await waitFor(() => received.size === expected, event.type + ' event ' + event.id)
  const elapsed = [...received.values()].map((receivedAt) => receivedAt - start).sort((a, b) => a - b)
  arrivals.delete(event.id)
  assert.equal(received.size, expected)
  assert.equal(received.has(sender), event.type === 'post')
  return {
    delivered: received.size,
    expected,
    senderSkipped: event.type === 'thread' && !received.has(sender),
    totalMs: performance.now() - start,
    p50Ms: percentile(elapsed, 0.5),
    p95Ms: percentile(elapsed, 0.95),
    maxMs: elapsed.at(-1),
  }
}

try {
  await new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', resolve)
  })
  port = http.address().port
  clients = Array.from(
    { length: receiverCount },
    (_, user) =>
      new WebSocket(
        'ws://127.0.0.1:' + port + '/api/communities/' + community + '/live',
        'treehole.synthetic',
        {
          origin: 'http://127.0.0.1:' + port,
          headers: { 'x-synthetic-user': String(user) },
          perMessageDeflate: false,
        },
      ),
  )
  await Promise.all(
    clients.map(
      (ws) =>
        new Promise((resolve, reject) => {
          ws.once('open', resolve)
          ws.once('error', reject)
        }),
    ),
  )
  clients.forEach((ws, user) =>
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString())
      const listeners = arrivals.get(message.id)
      if (listeners) listeners.set(user, performance.now())
    }),
  )
  assert.equal(clients.length, receiverCount)
  console.log(JSON.stringify({ loopbackOnly: true, community, receivers: receiverCount, repeats }))

  for (let trial = 1; trial <= repeats; trial++) {
    const post = { type: 'post', id: trial, category: '日常' }
    const threadComment = { type: 'thread', id: trial + repeats, commentCount: trial }
    const threadLike = { type: 'thread', id: trial + repeats * 2, likes: trial }
    console.log(JSON.stringify({ trial, type: post.type, ...(await broadcast(post, 0)) }))
    console.log(
      JSON.stringify({
        trial,
        type: threadComment.type,
        event: 'commentCount',
        ...(await broadcast(threadComment, 0)),
      }),
    )
    console.log(
      JSON.stringify({ trial, type: threadLike.type, event: 'likes', ...(await broadcast(threadLike, 0)) }),
    )
  }
} finally {
  for (const ws of clients) ws.terminate()
  await new Promise((resolve) => wss.close(resolve))
  if (http.listening) await new Promise((resolve) => http.close(resolve))
  database.close()
}

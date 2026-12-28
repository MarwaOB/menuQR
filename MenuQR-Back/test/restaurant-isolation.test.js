const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'test-only-secret';

const orders = [
  { id: 101, restaurant_id: 10, status: 'pending', type: 'internal', internal_client_id: 11 },
  { id: 202, restaurant_id: 20, status: 'pending', type: 'internal', internal_client_id: 22 }
];
const internalClients = [
  { id: 11, restaurant_id: 10, table_number: 1, session_token: null },
  { id: 22, restaurant_id: 20, table_number: 2, session_token: null }
];

const ownerFromQuery = (sql, values) => {
  const match = sql.match(/restaurant_id\s*=\s*\$(\d+)/i);
  return match ? values[Number(match[1]) - 1] : undefined;
};

const fakeDb = {
  async query(sql, values = []) {
    const query = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    if (query.includes('from internalclient') && query.includes('session_token = $3')) {
      const client = internalClients.find(
        (row) => row.id === Number(values[0]) &&
          row.restaurant_id === Number(values[1]) &&
          row.session_token === values[2]
      );
      return { rows: client ? [{ id: client.id, restaurant_id: client.restaurant_id }] : [], rowCount: client ? 1 : 0 };
    }

    if (query.startsWith('select') && query.includes('from internalclient')) {
      const ownerId = ownerFromQuery(sql, values);
      const rows = internalClients.filter((row) => ownerId === undefined || row.restaurant_id === Number(ownerId));
      return { rows, rowCount: rows.length };
    }

    if (query.startsWith('delete from internalclient')) {
      const ownerId = ownerFromQuery(sql, values);
      const index = internalClients.findIndex(
        (row) => row.id === Number(values[0]) &&
          (ownerId === undefined || row.restaurant_id === Number(ownerId))
      );
      if (index >= 0) internalClients.splice(index, 1);
      return { rows: [], rowCount: index >= 0 ? 1 : 0 };
    }

    if (query.startsWith('update ordertable')) {
      const ownerId = ownerFromQuery(sql, values);
      const order = orders.find(
        (row) => row.id === Number(values[1]) &&
          (ownerId === undefined || row.restaurant_id === Number(ownerId))
      );
      if (order) order.status = values[0];
      return { rows: [], rowCount: order ? 1 : 0 };
    }

    if (query.startsWith('select') && query.includes('from ordertable')) {
      const ownerId = ownerFromQuery(sql, values);
      const idMatch = sql.match(/\b(?:o\.)?id\s*=\s*\$(\d+)/i);
      const requestedId = idMatch ? Number(values[Number(idMatch[1]) - 1]) : undefined;
      const clientMatch = sql.match(/internal_client_id\s*=\s*\$(\d+)/i);
      const requestedClientId = clientMatch ? Number(values[Number(clientMatch[1]) - 1]) : undefined;
      const rows = orders.filter((row) =>
        (requestedId === undefined || row.id === requestedId) &&
        (ownerId === undefined || row.restaurant_id === Number(ownerId)) &&
        (requestedClientId === undefined || row.internal_client_id === requestedClientId)
      );
      return { rows, rowCount: rows.length };
    }

    return { rows: [], rowCount: 0 };
  },
  async withTransaction(callback) {
    return callback(this);
  }
};

const databasePath = require.resolve('../db');
require.cache[databasePath] = {
  id: databasePath,
  filename: databasePath,
  loaded: true,
  exports: fakeDb
};

const orderRoutes = require('../routes/orderRoutes');
const app = express();
app.use(express.json());
app.use('/api/order', orderRoutes);

let server;
let baseUrl;
before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/order`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

const restaurantToken = (restaurantId) =>
  jwt.sign({ restaurant_id: restaurantId }, process.env.JWT_SECRET);

const customerToken = (clientId, restaurantId) => {
  const token = jwt.sign(
    { client_id: clientId, client_type: 'internal', restaurant_id: restaurantId },
    process.env.JWT_SECRET
  );
  const client = internalClients.find((row) => row.id === clientId);
  client.session_token = token;
  return token;
};

test('one restaurant cannot list, inspect, or update another restaurant’s data', async () => {
  const token = restaurantToken(10);
  const headers = { Authorization: `Bearer ${token}` };

  const orderList = await fetch(`${baseUrl}/allOrders`, { headers });
  assert.equal(orderList.status, 200);
  assert.deepEqual((await orderList.json()).map((order) => order.id), [101]);

  const foreignOrder = await fetch(`${baseUrl}/202`, { headers });
  assert.equal(foreignOrder.status, 404);

  const update = await fetch(`${baseUrl}/update_status`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ order_id: 202, status: 'served' })
  });
  assert.equal(update.status, 404);
  assert.equal(orders.find((order) => order.id === 202).status, 'pending');
});

test('one restaurant cannot list or delete another restaurant’s clients', async () => {
  const headers = { Authorization: `Bearer ${restaurantToken(10)}` };

  const list = await fetch(`${baseUrl}/clients/internal`, { headers });
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).map((client) => client.id), [11]);

  const deletion = await fetch(`${baseUrl}/clients/internal/delete`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: 22 })
  });
  assert.equal(deletion.status, 404);
  assert.ok(internalClients.some((client) => client.id === 22));
});

test('a customer session cannot modify an order owned by another client', async () => {
  const token = customerToken(11, 10);
  const response = await fetch(`${baseUrl}/add_item`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ order_id: 202, dish_id: 5, quantity: 1 })
  });
  assert.equal(response.status, 404);
});

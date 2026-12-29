const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const express = require('express');

const today = new Date().toLocaleDateString('en-CA');
const queries = [];
const fakeDb = {
  async query(sql) {
    queries.push(sql);
    assert.doesNotMatch(sql, /restaurant_id/i);

    if (/FROM Menu/i.test(sql)) {
      return {
        rows: [{
          id: 6,
          name: 'Autumn Menu',
          date: today,
          formatted_date: today
        }]
      };
    }

    if (/FROM Dish d/i.test(sql)) {
      assert.match(sql, /JOIN Section s ON s\.id = d\.section_id/i);
      assert.match(sql, /WHERE d\.menu_id = \$1/i);
      return {
        rows: [{
          section_id: 12,
          section_name: 'Main Course',
          dish_id: 57,
          dish_name: 'Lamb tajine',
          description: 'Slow-cooked lamb.',
          price: '1800',
          image_url: null
        }]
      };
    }

    throw new Error(`Unexpected query: ${sql}`);
  }
};

const databasePath = require.resolve('../db');
require.cache[databasePath] = {
  id: databasePath,
  filename: databasePath,
  loaded: true,
  exports: fakeDb
};

const menuRoutes = require('../routes/menuRoutes');
const app = express();
app.use('/api/menu', menuRoutes);

let server;
let baseUrl;
before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/menu`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('public current menu loads using the deployed schema and menu relationships', async () => {
  const response = await fetch(`${baseUrl}/current`);
  assert.equal(response.status, 200);
  const menu = await response.json();

  assert.equal(menu.id, 6);
  assert.equal(menu.name, 'Autumn Menu');
  assert.equal(menu.sections[0].name, 'Main Course');
  assert.deepEqual(menu.sections[0].dishes[0], {
    id: 57,
    name: 'Lamb tajine',
    description: 'Slow-cooked lamb.',
    price: '1800',
    images: []
  });
  assert.equal(queries.length, 2);
});

const express = require('express');
const router = express.Router();
const db = require('../db');
const { authenticateToken, authenticateClient } = require('../middleware/auth');
const streamifier = require('streamifier');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const getCustomerOrder = async (client, orderId, customer) => {
  const clientColumn = customer.client_type === 'internal' ? 'internal_client_id' : 'external_client_id';
  const { rows } = await client.query(
    `SELECT id, menu_id FROM OrderTable
     WHERE id = $1 AND restaurant_id = $2 AND ${clientColumn} = $3`,
    [orderId, customer.restaurant_id, customer.client_id]
  );
  return rows[0] || null;
};

const customerDishBelongsToMenu = async (client, dishId, menuId, restaurantId) => {
  const { rows } = await client.query(
    `SELECT d.id FROM Dish d
     JOIN Menu m ON m.id = d.menu_id
     JOIN Section s ON s.id = d.section_id
     WHERE d.id = $1 AND d.menu_id = $2
       AND m.restaurant_id = $3 AND s.restaurant_id = $3`,
    [dishId, menuId, restaurantId]
  );
  return rows.length > 0;
};




// ======================
// CLIENT MANAGEMENT
// ======================

// Add internal client (table)
// Add internal client (table)
router.post('/clients/internal/add', async (req, res) => {
  try {
    const { table_number, menu_id } = req.body;

    if ((!table_number && table_number !== 0) || !menu_id) {
      return res.status(400).json({ error: 'table_number and menu_id are required' });
    }

    const { rows: menus } = await db.query(
      'SELECT restaurant_id FROM Menu WHERE id = $1 AND restaurant_id IS NOT NULL',
      [menu_id]
    );
    if (menus.length === 0) return res.status(404).json({ error: 'Menu not found' });

    const { client_id, session_token } = await db.withTransaction(async (client) => {
      const { rows: [result] } = await client.query(
        'INSERT INTO InternalClient (table_number, restaurant_id) VALUES ($1, $2) RETURNING id',
        [table_number, menus[0].restaurant_id]
      );
      const token = jwt.sign(
        { client_id: result.id, client_type: 'internal', restaurant_id: menus[0].restaurant_id },
        process.env.JWT_SECRET,
        { expiresIn: '12h' }
      );
      await client.query('UPDATE InternalClient SET session_token = $1 WHERE id = $2', [token, result.id]);
      return { client_id: result.id, session_token: token };
    });

    return res.status(201).json({
      client_id,
      table_number,
      session_token,
      client_type: 'internal'
    });
  } catch (error) {
    console.error('Error creating internal client:', error);
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Table is already occupied' });
    }
    return res.status(500).json({ error: 'Failed to create internal client' });
  }
});

// Add external client
router.post('/clients/external/add', async (req, res) => {
  const { address, phone_number, menu_id } = req.body;

  if (!address || !menu_id) {
    return res.status(400).json({ error: 'Address and menu_id are required' });
  }

  try {
    const { rows: menus } = await db.query(
      'SELECT restaurant_id FROM Menu WHERE id = $1 AND restaurant_id IS NOT NULL',
      [menu_id]
    );
    if (menus.length === 0) return res.status(404).json({ error: 'Menu not found' });

    const { client_id, session_token } = await db.withTransaction(async (client) => {
      const { rows: [result] } = await client.query(
        'INSERT INTO ExternalClient (address, phone_number, restaurant_id) VALUES ($1, $2, $3) RETURNING id',
        [address, phone_number, menus[0].restaurant_id]
      );
      const token = jwt.sign(
        { client_id: result.id, client_type: 'external', restaurant_id: menus[0].restaurant_id },
        process.env.JWT_SECRET,
        { expiresIn: '24h' }
      );
      await client.query('UPDATE ExternalClient SET session_token = $1 WHERE id = $2', [token, result.id]);
      return { client_id: result.id, session_token: token };
    });

    res.status(201).json({
      message: 'External client created successfully',
      client_id,
      session_token
    });
  } catch (err) {
    console.error('Error in POST /api/order/clients/external/add:', err);
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Address already exists' });
    }
    res.status(500).json({ error: 'Failed to create external client' });
  }
});

// Get all internal clients
router.get('/clients/internal', authenticateToken, async (req, res) => {
  console.log('GET /api/order/clients/internal - Request received');

  try {
    const { rows: clients } = await db.query(
      'SELECT id, table_number, restaurant_id, created_at FROM InternalClient WHERE restaurant_id = $1 ORDER BY table_number',
      [req.user.restaurant_id]
    );

    res.status(200).json(clients);
  } catch (err) {
    console.error('Error in GET /api/order/clients/internal:', err);
    res.status(500).json({ error: 'Failed to fetch internal clients' });
  }
});

// Get all external clients
router.get('/clients/external', authenticateToken, async (req, res) => {
  console.log('GET /api/order/clients/external - Request received');

  try {
    const { rows: clients } = await db.query(
      'SELECT id, address, phone_number, restaurant_id, created_at FROM ExternalClient WHERE restaurant_id = $1 ORDER BY created_at DESC',
      [req.user.restaurant_id]
    );

    res.status(200).json(clients);
  } catch (err) {
    console.error('Error in GET /api/order/clients/external:', err);
    res.status(500).json({ error: 'Failed to fetch external clients' });
  }
});

// Delete internal client
router.post('/clients/internal/delete', authenticateToken, async (req, res) => {
  console.log('POST /api/order/clients/internal/delete - Request received');
  console.log('Request body:', req.body);

  const { client_id } = req.body;

  if (!client_id) {
    return res.status(400).json({ error: 'Client ID is required' });
  }

  try {
    const result = await db.query(
      'DELETE FROM InternalClient WHERE id = $1 AND restaurant_id = $2',
      [client_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Client not found' });

    res.status(200).json({ message: 'Internal client deleted successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/clients/internal/delete:', err);
    res.status(500).json({ error: 'Failed to delete internal client' });
  }
});

// Delete external client
router.post('/clients/external/delete', authenticateToken, async (req, res) => {
  console.log('POST /api/order/clients/external/delete - Request received');
  console.log('Request body:', req.body);

  const { client_id } = req.body;

  if (!client_id) {
    return res.status(400).json({ error: 'Client ID is required' });
  }

  try {
    const result = await db.query(
      'DELETE FROM ExternalClient WHERE id = $1 AND restaurant_id = $2',
      [client_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Client not found' });

    res.status(200).json({ message: 'External client deleted successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/clients/external/delete:', err);
    res.status(500).json({ error: 'Failed to delete external client' });
  }
});

// ======================
// ORDER MANAGEMENT
// ======================

// Create a new order for the customer session that owns the client.
router.post('/add', authenticateClient, async (req, res) => {

  const { menu_id, client_id, client_type, dishes } = req.body;

  if (!menu_id || !client_id || !client_type || !dishes || !Array.isArray(dishes)) {
    return res.status(400).json({ error: 'Menu ID, client ID, client type and dishes array are required' });
  }

  if (!['internal', 'external'].includes(client_type)) {
    return res.status(400).json({ error: 'Client type must be internal or external' });
  }
  if (Number(client_id) !== Number(req.client.client_id) || client_type !== req.client.client_type) {
    return res.status(403).json({ error: 'Customer session does not match this client' });
  }

  try {
    const order_id = await db.withTransaction(async (client) => {
      const clientTable = client_type === 'internal' ? 'InternalClient' : 'ExternalClient';
      const clientColumn = client_type === 'internal' ? 'internal_client_id' : 'external_client_id';
      const { rows: ownedClients } = await client.query(
        `SELECT id FROM ${clientTable}
         WHERE id = $1 AND restaurant_id = $2 AND session_token = $3`,
        [client_id, req.client.restaurant_id, req.client.session_token]
      );
      if (ownedClients.length === 0) {
        const error = new Error('Client not found');
        error.code = 'NOT_FOUND';
        throw error;
      }

      const { rows: menus } = await client.query(
        'SELECT id FROM Menu WHERE id = $1 AND restaurant_id = $2',
        [menu_id, req.client.restaurant_id]
      );
      if (menus.length === 0) {
        const error = new Error('Menu not found');
        error.code = 'NOT_FOUND';
        throw error;
      }

      for (const [index, dish] of dishes.entries()) {
        if (!dish.dish_id || !Number.isInteger(Number(dish.quantity)) || Number(dish.quantity) < 1) {
          throw Object.assign(new Error(`Invalid dish at index ${index}`), { code: 'INVALID_DISH' });
        }
        const { rows: ownedDishes } = await client.query(
          `SELECT d.id FROM Dish d
           JOIN Menu m ON m.id = d.menu_id
           JOIN Section s ON s.id = d.section_id
           WHERE d.id = $1 AND d.menu_id = $2
             AND m.restaurant_id = $3 AND s.restaurant_id = $3`,
          [dish.dish_id, menu_id, req.client.restaurant_id]
        );
        if (ownedDishes.length === 0) {
          const error = new Error('Dish not found');
          error.code = 'NOT_FOUND';
          throw error;
        }
      }

      const { rows: [result] } = await client.query(
        `INSERT INTO OrderTable (restaurant_id, menu_id, ${clientColumn}, type, status)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [req.client.restaurant_id, menu_id, client_id, client_type, 'pending']
      );

      for (const dish of dishes) {
        await client.query(
          'INSERT INTO OrderItem (order_id, dish_id, quantity, special_requests, status) VALUES ($1, $2, $3, $4, $5)',
          [result.id, dish.dish_id, dish.quantity, '', 'pending']
        );
      }
      return result.id;
    });

    res.status(201).json({
      message: 'Order created successfully',
      order_id
    });
  } catch (err) {
    console.error('Error in POST /api/order/add:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Menu, client, or dish not found' });
    if (err.code === 'INVALID_DISH') return res.status(400).json({ error: 'Dish quantity must be a positive integer' });
    res.status(500).json({ error: 'Failed to create order' });
  }
});

// Get all orders for a restaurant
router.get('/allOrders', authenticateToken, async (req, res) => {
  console.log('GET /api/order/allOrders - Request received');

  const { status, date } = req.query;

  try {
    let sql = `
      SELECT o.*,
             ic.table_number,
             ec.address,
             ec.phone_number,
             CASE
               WHEN o.internal_client_id IS NOT NULL THEN 'Table ' || ic.table_number
               ELSE COALESCE(ec.address, 'N/A')
             END as customer_info
      FROM ordertable o
      LEFT JOIN InternalClient ic ON o.internal_client_id = ic.id AND ic.restaurant_id = o.restaurant_id
      LEFT JOIN ExternalClient ec ON o.external_client_id = ec.id AND ec.restaurant_id = o.restaurant_id
      WHERE 1=1
    `;
    const params = [req.user.restaurant_id];
    sql += ' AND o.restaurant_id = $1';

    if (status) {
      sql += ` AND o.status = $${params.length + 1}`;
      params.push(status);
    }

    if (date) {
      sql += ` AND DATE(o.created_at) = $${params.length + 1}`;
      params.push(date);
    }

    sql += ' ORDER BY o.created_at DESC';

    const { rows } = await db.query(sql, params);

    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/order/allOrders:', err);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// Update order status
router.post('/update_status', authenticateToken, async (req, res) => {
  console.log('POST /api/order/update_status - Request received');
  console.log('Request body:', req.body);

  const { order_id, status } = req.body;

  if (!order_id || !status) {
    return res.status(400).json({ error: 'Order ID and status are required' });
  }

  if (!['pending', 'served', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status value' });
  }

  try {
    const result = await db.query(
      'UPDATE ordertable SET status=$1 WHERE id=$2 AND restaurant_id=$3',
      [status, order_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Order not found' });

    res.status(200).json({ message: 'Order status updated successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/update_status:', err);
    res.status(500).json({ error: 'Failed to update order status' });
  }
});

// Cancel order
router.post('/cancel', authenticateToken, async (req, res) => {
  console.log('POST /api/order/cancel - Request received');
  console.log('Request body:', req.body);

  const { order_id } = req.body;

  if (!order_id) {
    return res.status(400).json({ error: 'Order ID is required' });
  }

  try {
    const result = await db.query(
      'UPDATE ordertable SET status=$1 WHERE id=$2 AND restaurant_id=$3',
      ['cancelled', order_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Order not found' });

    res.status(200).json({ message: 'Order cancelled successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/cancel:', err);
    res.status(500).json({ error: 'Failed to cancel order' });
  }
});

// Delete order (complete removal)
router.post('/delete', authenticateToken, async (req, res) => {
  console.log('POST /api/order/delete - Request received');
  console.log('Request body:', req.body);

  const { order_id } = req.body;

  if (!order_id) {
    return res.status(400).json({ error: 'Order ID is required' });
  }

  try {
    await db.withTransaction(async (client) => {
      const { rows: orders } = await client.query(
        'SELECT id FROM OrderTable WHERE id = $1 AND restaurant_id = $2 FOR UPDATE',
        [order_id, req.user.restaurant_id]
      );
      if (orders.length === 0) {
        const error = new Error('Order not found');
        error.code = 'NOT_FOUND';
        throw error;
      }
      await client.query('DELETE FROM OrderItem WHERE order_id = $1', [order_id]);
      await client.query(
        'DELETE FROM OrderTable WHERE id = $1 AND restaurant_id = $2',
        [order_id, req.user.restaurant_id]
      );
    });
    res.status(200).json({ message: 'Order and associated items deleted successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/delete:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (err.code === '23503') {
      res.status(400).json({ error: 'Cannot delete order because it is referenced by other records' });
    } else {
      res.status(500).json({ error: 'Failed to delete order' });
    }
  }
});

// Add item to existing order
router.post('/add_item', authenticateClient, async (req, res) => {
  const { order_id, dish_id, quantity } = req.body;

  if (!order_id || !dish_id || !Number.isInteger(Number(quantity)) || Number(quantity) < 1) {
    return res.status(400).json({ error: 'Order ID, dish ID and quantity are required' });
  }

  try {
    await db.withTransaction(async (client) => {
      const order = await getCustomerOrder(client, order_id, req.client);
      if (!order) throw Object.assign(new Error('Order not found'), { code: 'NOT_FOUND' });
      if (!await customerDishBelongsToMenu(client, dish_id, order.menu_id, req.client.restaurant_id)) {
        throw Object.assign(new Error('Dish not found'), { code: 'NOT_FOUND' });
      }
      const { rows: existingItem } = await client.query(
        'SELECT id FROM OrderItem WHERE order_id = $1 AND dish_id = $2',
        [order_id, dish_id]
      );
      if (existingItem.length > 0) {
        await client.query(
          'UPDATE OrderItem SET quantity = quantity + $1 WHERE order_id = $2 AND dish_id = $3',
          [quantity, order_id, dish_id]
        );
      } else {
        await client.query(
          'INSERT INTO OrderItem (order_id, dish_id, quantity, status) VALUES ($1, $2, $3, $4)',
          [order_id, dish_id, quantity, 'pending']
        );
      }
    });
    res.status(200).json({ message: 'Item added to order successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/add_item:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Order or dish not found' });
    res.status(500).json({ error: 'Failed to add item to order' });
  }
});

// Remove item from order
router.post('/remove_item', authenticateClient, async (req, res) => {
  const { order_id, dish_id } = req.body;

  if (!order_id || !dish_id) {
    return res.status(400).json({ error: 'Order ID and dish ID are required' });
  }

  try {
    const result = await db.withTransaction(async (client) => {
      const order = await getCustomerOrder(client, order_id, req.client);
      if (!order) throw Object.assign(new Error('Order not found'), { code: 'NOT_FOUND' });
      if (!await customerDishBelongsToMenu(client, dish_id, order.menu_id, req.client.restaurant_id)) {
        throw Object.assign(new Error('Dish not found'), { code: 'NOT_FOUND' });
      }
      return client.query(
        'DELETE FROM OrderItem WHERE order_id = $1 AND dish_id = $2',
        [order_id, dish_id]
      );
    });
    if (result.rowCount === 0) return res.status(404).json({ error: 'Order item not found' });

    res.status(200).json({ message: 'Item removed from order successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/remove_item:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Order or dish not found' });
    res.status(500).json({ error: 'Failed to remove item from order' });
  }
});

// Update item quantity in order
router.post('/update_item_quantity', authenticateClient, async (req, res) => {
  const { order_id, dish_id, quantity } = req.body;

  if (!order_id || !dish_id || quantity === undefined) {
    return res.status(400).json({ error: 'Order ID, dish ID and quantity are required' });
  }

  try {
    const result = await db.withTransaction(async (client) => {
      const order = await getCustomerOrder(client, order_id, req.client);
      if (!order) throw Object.assign(new Error('Order not found'), { code: 'NOT_FOUND' });
      if (!await customerDishBelongsToMenu(client, dish_id, order.menu_id, req.client.restaurant_id)) {
        throw Object.assign(new Error('Dish not found'), { code: 'NOT_FOUND' });
      }
      return quantity <= 0
        ? client.query('DELETE FROM OrderItem WHERE order_id = $1 AND dish_id = $2', [order_id, dish_id])
        : client.query(
          'UPDATE OrderItem SET quantity = $1 WHERE order_id = $2 AND dish_id = $3',
          [quantity, order_id, dish_id]
        );
    });
    if (result.rowCount === 0) return res.status(404).json({ error: 'Order item not found' });

    res.status(200).json({ message: 'Item quantity updated successfully' });
  } catch (err) {
    console.error('Error in POST /api/order/update_item_quantity:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Order or dish not found' });
    res.status(500).json({ error: 'Failed to update item quantity' });
  }
});

// Get specific order with items
router.get('/:order_id', authenticateToken, async (req, res) => {
  console.log('GET /api/order/:order_id - Request received');

  const { order_id } = req.params;

  try {
    // Get order info
    const orderSql = `
      SELECT o.*, m.name as menu_name, m.date as menu_date,
             ic.table_number, ec.address, ec.phone_number
      FROM ordertable o
      JOIN menu m ON o.menu_id = m.id AND m.restaurant_id = o.restaurant_id
      LEFT JOIN internalclient ic ON o.internal_client_id = ic.id AND ic.restaurant_id = o.restaurant_id
      LEFT JOIN externalclient ec ON o.external_client_id = ec.id AND ec.restaurant_id = o.restaurant_id
      WHERE o.id = $1 AND o.restaurant_id = $2
    `;
    const { rows: orders } = await db.query(orderSql, [order_id, req.user.restaurant_id]);

    if (orders.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    // Get order items
    const itemsSql = `
      SELECT oi.*, d.name as dish_name, d.description, d.price, s.name as section_name
      FROM orderitem oi
      JOIN dish d ON oi.dish_id = d.id
      JOIN section s ON d.section_id = s.id AND s.restaurant_id = $2
      JOIN menu m ON m.id = d.menu_id AND m.restaurant_id = $2
      JOIN OrderTable o ON o.id = oi.order_id AND o.restaurant_id = $2
      WHERE oi.order_id = $1
    `;
    const { rows: items } = await db.query(itemsSql, [order_id, req.user.restaurant_id]);

    const orderData = {
      ...orders[0],
      items
    };

    res.status(200).json(orderData);
  } catch (err) {
    console.error('Error in GET /api/order/:order_id:', err);
    res.status(500).json({ error: 'Failed to fetch order details' });
  }
});

// ======================
// ADVANCED FEATURES
// ======================

// Get table status for internal clients
router.get('/tables/status', authenticateToken, async (req, res) => {
  console.log('GET /api/order/tables/status - Request received');

  try {
    const sql = `
      SELECT
        ic.id, ic.table_number, ic.created_at,
        COUNT(o.id) as active_orders,
        MAX(o.created_at) as last_order_time,
        CASE
          WHEN COUNT(CASE WHEN o.status IN ('pending', 'preparing') THEN 1 END) > 0 THEN 'busy'
          WHEN COUNT(o.id) > 0 THEN 'occupied'
          ELSE 'available'
        END as table_status
      FROM InternalClient ic
      LEFT JOIN OrderTable o ON ic.id = o.internal_client_id
        AND o.type = 'internal'
        AND o.restaurant_id = $1
        AND o.created_at::date = CURRENT_DATE
      WHERE ic.restaurant_id = $1
      GROUP BY ic.id, ic.table_number, ic.created_at
      ORDER BY ic.table_number
    `;

    const { rows } = await db.query(sql, [req.user.restaurant_id]);

    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/order/tables/status:', err);
    res.status(500).json({ error: 'Failed to fetch table status' });
  }
});

// Get live kitchen orders (pending/preparing)
router.get('/kitchen/live_orders', authenticateToken, async (req, res) => {
  console.log('GET /api/order/kitchen/live_orders - Request received');

  try {
    const sql = `
      SELECT
        o.id as order_id, o.status, o.created_at, o.type as client_type,
        ic.table_number, ec.address,
        STRING_AGG(d.name || ' x' || oi.quantity, ', ' ORDER BY d.name) as order_items,
        SUM(d.price * oi.quantity) as total_amount
      FROM OrderTable o
      LEFT JOIN InternalClient ic ON o.internal_client_id = ic.id AND ic.restaurant_id = o.restaurant_id
      LEFT JOIN ExternalClient ec ON o.external_client_id = ec.id AND ec.restaurant_id = o.restaurant_id
      JOIN OrderItem oi ON o.id = oi.order_id
      JOIN Dish d ON oi.dish_id = d.id
      JOIN Menu m ON m.id = d.menu_id AND m.restaurant_id = o.restaurant_id
      JOIN Section s ON s.id = d.section_id AND s.restaurant_id = o.restaurant_id
      WHERE o.restaurant_id = $1
        AND o.status IN ('pending', 'preparing')
        AND o.created_at::date = CURRENT_DATE
      GROUP BY o.id, ic.table_number, ec.address
      ORDER BY o.created_at ASC
    `;

    const { rows } = await db.query(sql, [req.user.restaurant_id]);

    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/order/kitchen/live_orders:', err);
    res.status(500).json({ error: 'Failed to fetch live kitchen orders' });
  }
});

// Get order queue with estimated wait times
router.get('/orders/queue', authenticateToken, async (req, res) => {
  console.log('GET /api/order/orders/queue - Request received');

  try {
    const sql = `
      SELECT
        o.id, o.status, o.created_at, o.type as client_type,
        ic.table_number, ec.address, ec.phone_number
      FROM OrderTable o
      LEFT JOIN InternalClient ic ON o.internal_client_id = ic.id AND ic.restaurant_id = o.restaurant_id
      LEFT JOIN ExternalClient ec ON o.external_client_id = ec.id AND ec.restaurant_id = o.restaurant_id
      WHERE o.restaurant_id = $1
        AND o.status IN ('pending', 'preparing')
        AND o.created_at::date = CURRENT_DATE
      ORDER BY o.created_at ASC
    `;

    const { rows } = await db.query(sql, [req.user.restaurant_id]);

    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/order/orders/queue:', err);
    res.status(500).json({ error: 'Failed to fetch order queue' });
  }
});

// ======================
// HELPER FUNCTIONS
// ======================


module.exports = router;
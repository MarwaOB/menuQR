const express = require('express');
const router = express.Router();
const db = require('../db');
const { authenticateToken } = require('../middleware/auth');

// ======================
// ANALYTICS & REPORTS
// ======================

// Get order analytics for a restaurant with period comparison
router.get('/analytics/orders', authenticateToken, async (req, res) => {
  console.log('GET /api/statistics/analytics/orders - Request received');
  
  const { start_date, end_date } = req.query;
  
  try {
    // Current period query
    let currentSql = `
      SELECT 
        COUNT(*) as total_orders,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_orders,
        COUNT(CASE WHEN status = 'served' THEN 1 END) as served_orders,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_orders,
        COUNT(CASE WHEN type = 'internal' THEN 1 END) as internal_orders,
        COUNT(CASE WHEN type = 'external' THEN 1 END) as external_orders
      FROM ordertable
      WHERE restaurant_id = $1
    `;
    
    let currentParams = [req.user.restaurant_id];
    let previousSql = currentSql;
    let previousParams = [req.user.restaurant_id];

    if (start_date && end_date) {
      currentSql += ' AND DATE(created_at) BETWEEN $2 AND $3';
      currentParams = [req.user.restaurant_id, start_date, end_date];
      
      // Calculate previous period dates
      const startDateObj = new Date(start_date);
      const endDateObj = new Date(end_date);
      const daysDiff = Math.ceil((endDateObj - startDateObj) / (1000 * 60 * 60 * 24));
      
      const prevEndDate = new Date(startDateObj);
      prevEndDate.setDate(prevEndDate.getDate() - 1);
      const prevStartDate = new Date(prevEndDate);
      prevStartDate.setDate(prevStartDate.getDate() - daysDiff);
      
      previousSql += ' AND DATE(created_at) BETWEEN $2 AND $3';
      previousParams = [
        req.user.restaurant_id,
        prevStartDate.toISOString().split('T')[0],
        prevEndDate.toISOString().split('T')[0]
      ];
    }

    // Execute both queries
    const { rows: currentRows } = await db.query(currentSql, currentParams);
    const { rows: previousRows } = await db.query(previousSql, previousParams);
    
    const current = currentRows[0] || {
      total_orders: 0,
      pending_orders: 0,
      served_orders: 0,
      cancelled_orders: 0,
      internal_orders: 0,
      external_orders: 0
    };

    const previous = previousRows[0] || {
      total_orders: 0,
      pending_orders: 0,
      served_orders: 0,
      cancelled_orders: 0,
      internal_orders: 0,
      external_orders: 0
    };

    // Calculate percentage changes
    const calculateChange = (current, previous) => {
      if (previous === 0) return current > 0 ? 100 : 0;
      return ((current - previous) / previous) * 100;
    };

    const result = {
      ...current,
      changes: {
        total_orders: calculateChange(current.total_orders, previous.total_orders),
        internal_orders: calculateChange(current.internal_orders, previous.internal_orders),
        external_orders: calculateChange(current.external_orders, previous.external_orders)
      }
    };
    
    res.status(200).json(result);
  } catch (err) {
    console.error('Error in GET /api/statistics/analytics/orders:', err);
    res.status(500).json({ error: 'Failed to fetch order analytics' });
  }
});

// Get popular dishes analytics
router.get('/analytics/popular_dishes', authenticateToken, async (req, res) => {
  console.log('GET /api/statistics/analytics/popular_dishes - Request received');
  
  const { limit = 10 } = req.query;
  
  try {
    const sql = `
      SELECT 
        d.id, d.name, d.description, d.price,
        s.name as section_name,
        m.name as menu_name,
        COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity ELSE 0 END), 0) as total_ordered,
        COUNT(DISTINCT o.id) as times_ordered
      FROM Dish d
      JOIN Menu m ON d.menu_id = m.id
      JOIN Section s ON d.section_id = s.id AND s.restaurant_id = m.restaurant_id
      LEFT JOIN orderitem oi ON d.id = oi.dish_id
      LEFT JOIN ordertable o ON oi.order_id = o.id
        AND o.status != 'cancelled' AND o.restaurant_id = m.restaurant_id
      WHERE m.restaurant_id = $1
      GROUP BY d.id, d.name, d.description, d.price, s.name, m.name
      ORDER BY total_ordered DESC, times_ordered DESC
      LIMIT $2
    `;
    
    const { rows } = await db.query(sql, [req.user.restaurant_id, parseInt(limit)]);
    
    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/statistics/analytics/popular_dishes:', err);
    res.status(500).json({ error: 'Failed to fetch popular dishes' });
  }
});

// Get revenue analytics with period comparison
router.get('/analytics/revenue', authenticateToken, async (req, res) => {
  console.log('GET /api/statistics/analytics/revenue - Request received');
  
  const { start_date, end_date } = req.query;
  
  try {
    // Current period revenue
    let currentSql = `
      SELECT 
        DATE(o.created_at) as order_date,
        COALESCE(SUM(d.price * oi.quantity), 0) as daily_revenue,
        COUNT(DISTINCT o.id) as orders_count
      FROM ordertable o
      JOIN orderitem oi ON o.id = oi.order_id
      JOIN Dish d ON oi.dish_id = d.id
      JOIN Menu m ON m.id = d.menu_id AND m.restaurant_id = o.restaurant_id
      WHERE o.restaurant_id = $1 AND o.status = 'served'
    `;
    
    let totalRevenueSql = `
      SELECT COALESCE(SUM(d.price * oi.quantity), 0) as total_revenue
      FROM ordertable o
      JOIN orderitem oi ON o.id = oi.order_id
      JOIN Dish d ON oi.dish_id = d.id
      JOIN Menu m ON m.id = d.menu_id AND m.restaurant_id = o.restaurant_id
      WHERE o.restaurant_id = $1 AND o.status = 'served'
    `;
    
    let currentParams = [req.user.restaurant_id];
    let totalCurrentParams = [req.user.restaurant_id];
    let totalPreviousParams = [];

    if (start_date && end_date) {
      currentSql += ' AND DATE(o.created_at) BETWEEN $2 AND $3';
      currentParams = [req.user.restaurant_id, start_date, end_date];
      
      totalRevenueSql += ' AND DATE(o.created_at) BETWEEN $2 AND $3';
      totalCurrentParams = [req.user.restaurant_id, start_date, end_date];
      
      // Calculate previous period for total revenue comparison
      const startDateObj = new Date(start_date);
      const endDateObj = new Date(end_date);
      const daysDiff = Math.ceil((endDateObj - startDateObj) / (1000 * 60 * 60 * 24));
      
      const prevEndDate = new Date(startDateObj);
      prevEndDate.setDate(prevEndDate.getDate() - 1);
      const prevStartDate = new Date(prevEndDate);
      prevStartDate.setDate(prevStartDate.getDate() - daysDiff);
      
      totalPreviousParams = [
        prevStartDate.toISOString().split('T')[0],
        prevEndDate.toISOString().split('T')[0]
      ];
    }

    currentSql += ' GROUP BY DATE(o.created_at) ORDER BY order_date DESC';

    // Execute queries
    const { rows: dailyRows } = await db.query(currentSql, currentParams);
    const { rows: currentRevenueRows } = await db.query(totalRevenueSql, totalCurrentParams);
    
    let revenueChange = 0;
    if (start_date && end_date && totalPreviousParams.length > 0) {
      const previousRevenueSql = `
        SELECT COALESCE(SUM(d.price * oi.quantity), 0) as total_revenue
        FROM ordertable o
        JOIN OrderItem oi ON o.id = oi.order_id
        JOIN Dish d ON oi.dish_id = d.id
        JOIN Menu m ON m.id = d.menu_id AND m.restaurant_id = o.restaurant_id
        WHERE o.restaurant_id = $1 AND o.status = 'served'
          AND DATE(o.created_at) BETWEEN $2 AND $3
      `;
      
      const { rows: previousRevenueRows } = await db.query(previousRevenueSql, [
        req.user.restaurant_id,
        ...totalPreviousParams
      ]);
      
      const currentTotal = currentRevenueRows[0]?.total_revenue || 0;
      const previousTotal = previousRevenueRows[0]?.total_revenue || 0;
      
      if (previousTotal > 0) {
        revenueChange = ((currentTotal - previousTotal) / previousTotal) * 100;
      } else if (currentTotal > 0) {
        revenueChange = 100;
      }
    }
    
    res.status(200).json({
      daily_data: dailyRows,
      total_revenue: currentRevenueRows[0]?.total_revenue || 0,
      revenue_change: revenueChange
    });
  } catch (err) {
    console.error('Error in GET /api/statistics/analytics/revenue:', err);
    res.status(500).json({ error: 'Failed to fetch revenue analytics' });
  }
});

module.exports = router;
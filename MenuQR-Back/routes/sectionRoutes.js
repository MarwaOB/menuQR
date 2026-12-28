const express = require('express');
const router = express.Router();
const db = require('../db');
const { authenticateToken } = require('../middleware/auth');

// ======================
// SECTION MANAGEMENT
// ======================

// Add a new section
router.post('/add', authenticateToken, async (req, res) => {
  console.log('POST /api/section/add - Request received');
  console.log('Request body:', req.body);

  const { name } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Section name is required' });
  }

  try {
    const sql = 'INSERT INTO Section (name, restaurant_id) VALUES ($1, $2) RETURNING id';
    const { rows: [result] } = await db.query(sql, [name, req.user.restaurant_id]);

    res.status(201).json({
      message: 'Section created successfully',
      section_id: result.id
    });
  } catch (err) {
    console.error('Error in POST /api/section/add:', err);
    if (err.code === '23505') {
      res.status(409).json({ error: 'Section name already exists' });
    } else {
      res.status(500).json({ error: 'Failed to create section' });
    }
  }
});

// Get all sections
router.get('/allSections', authenticateToken, async (req, res) => {
  console.log('GET /api/section/allSections - Request received');

  try {
    const sql = 'SELECT * FROM Section WHERE restaurant_id = $1 ORDER BY name';
    const { rows } = await db.query(sql, [req.user.restaurant_id]);

    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/section/allSections:', err);
    res.status(500).json({ error: 'Failed to fetch sections' });
  }
});

// Update section
router.post('/modify', authenticateToken, async (req, res) => {
  console.log('POST /api/section/modify - Request received');
  console.log('Request body:', req.body);

  const { section_id, name } = req.body;

  if (!section_id || !name) {
    return res.status(400).json({ error: 'Section ID and name are required' });
  }

  try {
    const result = await db.query(
      'UPDATE Section SET name = $1 WHERE id = $2 AND restaurant_id = $3',
      [name, section_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Section not found' });

    res.status(200).json({ message: 'Section updated successfully' });
  } catch (err) {
    console.error('Error in POST /api/section/modify:', err);
    res.status(500).json({ error: 'Failed to update section' });
  }
});

// Delete section
router.post('/delete', authenticateToken, async (req, res) => {
  console.log('POST /api/section/delete - Request received');
  console.log('Request body:', req.body);

  const { section_id } = req.body;

  if (!section_id) {
    return res.status(400).json({ error: 'Section ID is required' });
  }

  try {
    const result = await db.query(
      'DELETE FROM Section WHERE id = $1 AND restaurant_id = $2',
      [section_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Section not found' });

    res.status(200).json({ message: 'Section deleted successfully' });
  } catch (err) {
    console.error('Error in POST /api/section/delete:', err);
    res.status(500).json({ error: 'Failed to delete section' });
  }
});

module.exports = router;
const express = require('express');
const router = express.Router();
const db = require('../db');
const streamifier = require('streamifier');
const fs = require('fs');
const path = require('path');
const { authenticateToken } = require('../middleware/auth');

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// ======================
// UTILITY FUNCTIONS
// ======================

// Search dishes across all menus of the restaurant
router.get('/search', authenticateToken, async (req, res) => {
  console.log('GET /api/dish/search - Request received');
  
  const { query, section_id, min_price, max_price } = req.query;
  
  try {
    let sql = `
      SELECT d.*, s.name as section_name, m.name as menu_name, m.date as menu_date
      FROM Dish d
      JOIN Section s ON d.section_id = s.id AND s.restaurant_id = $1
      JOIN Menu m ON d.menu_id = m.id
      WHERE m.restaurant_id = $1
    `;
    const params = [req.user.restaurant_id];

    if (query) {
      sql += ' AND (d.name ILIKE $' + (params.length + 1) + ' OR d.description ILIKE $' + (params.length + 2) + ')';
      params.push(`%${query}%`, `%${query}%`);
    }

    if (section_id) {
      sql += ' AND d.section_id = $' + (params.length + 1);
      params.push(section_id);
    }

    if (min_price) {
      sql += ' AND d.price >= $' + (params.length + 1);
      params.push(min_price);
    }

    if (max_price) {
      sql += ' AND d.price <= $' + (params.length + 1);
      params.push(max_price);
    }

    sql += ' ORDER BY d.name';

    const { rows } = await db.query(sql, params);
    
    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/dish/search:', err);
    res.status(500).json({ error: 'Failed to search dishes' });
  }
});

// ======================
// DISH MANAGEMENT
// ======================

// Add a new dish
router.post('/add', authenticateToken, async (req, res) => {
  console.log('POST /api/dish/add - Request received');
  console.log('Request body:', req.body);
  
  const { name, description, price, section_id, menu_id } = req.body;

  if (!name || !section_id || !menu_id) {
    return res.status(400).json({ error: 'Name, section_id and menu_id are required' });
  }

  try {
    const sql = `
      INSERT INTO Dish (name, description, price, section_id, menu_id)
      SELECT $1, $2, $3, s.id, m.id
      FROM Menu m
      JOIN Section s ON s.id = $4
      WHERE m.id = $5 AND m.restaurant_id = $6 AND s.restaurant_id = $6
      RETURNING id
    `;
    const result = await db.query(sql, [name, description, price, section_id, menu_id, req.user.restaurant_id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Menu or section not found' });
    
    res.status(201).json({ 
      message: 'Dish created successfully', 
      dish_id: result.rows[0].id 
    });
  } catch (err) {
    console.error('Error in POST /api/dish/add:', err);
    res.status(500).json({ error: 'Failed to create dish' });
  }
});

// Get dishes by menu
router.get('/menus/:menu_id/dishes', authenticateToken, async (req, res) => {
  console.log('GET /api/dish/:menu_id/dishes - Request received');
  
  const { menu_id } = req.params;
  
  try {
    const sql = `
      SELECT d.*, s.name as section_name 
      FROM Dish d 
      JOIN Section s ON d.section_id = s.id AND s.restaurant_id = $2
      JOIN Menu m ON m.id = d.menu_id
      WHERE d.menu_id = $1 AND m.restaurant_id = $2
      ORDER BY s.name, d.name
    `;
    const { rows } = await db.query(sql, [menu_id, req.user.restaurant_id]);
    
    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/dish/:menu_id/dishes:', err);
    res.status(500).json({ error: 'Failed to fetch dishes' });
  }
});

// Get specific dish
router.get('/:dish_id', authenticateToken, async (req, res) => {
  console.log('GET /api/dish/:dish_id - Request received');
  
  const { dish_id } = req.params;
  
  try {
    const sql = `
      SELECT d.*, s.name as section_name 
      FROM Dish d 
      JOIN Section s ON d.section_id = s.id AND s.restaurant_id = $2
      JOIN Menu m ON m.id = d.menu_id
      WHERE d.id = $1 AND m.restaurant_id = $2
    `;
    const { rows } = await db.query(sql, [dish_id, req.user.restaurant_id]);
    
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Dish not found' });
    }

    res.status(200).json(rows[0]);
  } catch (err) {
    console.error('Error in GET /api/dish/:dish_id:', err);
    res.status(500).json({ error: 'Failed to fetch dish' });
  }
});

// Update dish
router.post('/modify', authenticateToken, async (req, res) => {
  console.log('POST /api/dish/modify - Request received');
  console.log('Request body:', req.body);
  
  const { dish_id, name, description, price, section_id } = req.body;

  if (!dish_id || !name || !section_id) {
    return res.status(400).json({ error: 'Dish ID, name and section_id are required' });
  }

  try {
    const sql = `
      UPDATE Dish d
      SET name = $1, description = $2, price = $3, section_id = $4
      WHERE d.id = $5
        AND EXISTS (
          SELECT 1 FROM Menu m JOIN Section s ON s.id = $4
          WHERE m.id = d.menu_id AND m.restaurant_id = $6 AND s.restaurant_id = $6
        )
      RETURNING d.id
    `;
    const result = await db.query(sql, [name, description, price, section_id, dish_id, req.user.restaurant_id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Dish or section not found' });
    
    res.status(200).json({ message: 'Dish updated successfully' });
  } catch (err) {
    console.error('Error in POST /api/dish/modify:', err);
    res.status(500).json({ error: 'Failed to update dish' });
  }
});

// Delete dish
router.post('/delete', authenticateToken, async (req, res) => {
  console.log('POST /api/dish/delete - Request received');
  console.log('Request body:', req.body);
  
  const { dish_id } = req.body;

  if (!dish_id) {
    return res.status(400).json({ error: 'Dish ID is required' });
  }

  try {
    // Delete associated images first
    const { rows: ownedDishes } = await db.query(
      `SELECT d.id FROM Dish d JOIN Menu m ON m.id = d.menu_id
       WHERE d.id = $1 AND m.restaurant_id = $2`,
      [dish_id, req.user.restaurant_id]
    );
    if (ownedDishes.length === 0) return res.status(404).json({ error: 'Dish not found' });
    const { rows: images } = await db.query('SELECT * FROM DishImage WHERE dish_id = $1', [dish_id]);
    const cloudinary = req.app.get('cloudinary');
    
    for (const image of images) {
      // Delete from Cloudinary
      if (image.public_id) {
        await cloudinary.uploader.destroy(image.public_id);
      }
      // Delete local file
      if (image.local_filename && fs.existsSync(image.local_filename)) {
  fs.unlinkSync(image.local_filename);
}

    }

    await db.query(
      `DELETE FROM Dish WHERE id = $1 AND menu_id IN
       (SELECT id FROM Menu WHERE restaurant_id = $2)`,
      [dish_id, req.user.restaurant_id]
    );
    
    res.status(200).json({ message: 'Dish deleted successfully' });
  } catch (err) {
    console.error('Error in POST /api/dish/delete:', err);
    res.status(500).json({ error: 'Failed to delete dish' });
  }
});

// Upload dish image
router.post('/image/upload', authenticateToken, (req, res, next) => {
  const upload = req.app.get('upload');
  upload.single('image')(req, res, function (err) {
    if (err) {
      return res.status(400).json({ error: 'Image upload failed' });
    }
    next();
  });
}, async (req, res) => {
  const cloudinary = req.app.get('cloudinary');
  // Remove this line: const db = req.app.get('db');
  // The db is already imported at the top of the file
  const { dish_id } = req.body;

  if (!dish_id || !req.file) {
    return res.status(400).json({ error: 'Dish ID and image file are required' });
  }

  try {
    // Check if dish exists first
    const dishResult = await db.query(
      `SELECT d.id FROM Dish d JOIN Menu m ON m.id = d.menu_id
       WHERE d.id = $1 AND m.restaurant_id = $2`,
      [dish_id, req.user.restaurant_id]
    );
    if (dishResult.rows.length === 0) {
      return res.status(404).json({ error: 'Dish not found' });
    }

    // Save locally
    const localFileName = `dish_${dish_id}_${Date.now()}.${req.file.originalname.split('.').pop()}`;
    const localPath = path.join(uploadsDir, localFileName);
    fs.writeFileSync(localPath, req.file.buffer);

    // Upload to Cloudinary
    const uploadToCloudinary = () => new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { resource_type: 'image', folder: 'dish_images' },
        (error, result) => {
          if (error) return reject(error);
          resolve(result);
        }
      );
      streamifier.createReadStream(req.file.buffer).pipe(stream);
    });

    const cloudinaryResult = await uploadToCloudinary();

    // Save to database
    const sql = 'INSERT INTO DishImage (dish_id, image_url, public_id, local_filename) VALUES ($1, $2, $3, $4) RETURNING id';
    const result = await db.query(sql, [
      dish_id,
      cloudinaryResult.secure_url,
      cloudinaryResult.public_id,
      localFileName
    ]);
    
    if (result.rows.length === 0) {
      throw new Error('Failed to save dish image - no ID returned');
    }

    res.status(201).json({
      message: 'Dish image uploaded successfully',
      cloudinary_url: cloudinaryResult.secure_url,
      local_path: localPath
    });

  } catch (err) {
    console.error('Error in POST /api/dish/image/upload:', err);
    res.status(500).json({ error: 'Failed to upload dish image' });
  }
});

// Get dish images
router.get('/:dish_id/images', authenticateToken, async (req, res) => {
  console.log('GET /api/dish/:dish_id/images - Request received');
  
  const { dish_id } = req.params;
  
  try {
    const sql = `
      SELECT di.image_url
      FROM DishImage di
      JOIN Dish d ON d.id = di.dish_id
      JOIN Menu m ON m.id = d.menu_id
      WHERE d.id = $1 AND m.restaurant_id = $2
    `;
    const { rows } = await db.query(sql, [dish_id, req.user.restaurant_id]);
    
    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/dish/:dish_id/images:', err);
    res.status(500).json({ error: 'Failed to fetch dish images' });
  }
});

// Remove dish image
router.post('/image/remove', authenticateToken, async (req, res) => {
  console.log('POST /api/dish/image/remove - Request received');
  console.log('Request body:', req.body);
  
  const { dish_id, image_url } = req.body;
  const cloudinary = req.app.get('cloudinary');

  if (!dish_id || !image_url) {
    return res.status(400).json({ error: 'Dish ID and image URL are required' });
  }

  try {
    // Get image info from DB
    const { rows } = await db.query(
      `SELECT di.* FROM DishImage di
       JOIN Dish d ON d.id = di.dish_id
       JOIN Menu m ON m.id = d.menu_id
       WHERE d.id = $1 AND di.image_url = $2 AND m.restaurant_id = $3`,
      [dish_id, image_url, req.user.restaurant_id]
    );
    
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Image not found' });
    }

    const imageInfo = rows[0];

    // Delete from Cloudinary
    if (imageInfo.public_id) {
      await cloudinary.uploader.destroy(imageInfo.public_id);
    }

    // Delete local file
    const localPath = imageInfo.local_path;
if (localPath && fs.existsSync(localPath)) {
  fs.unlinkSync(localPath);
}


    // Delete from DB
    await db.query(
      `DELETE FROM DishImage WHERE dish_id = $1 AND image_url = $2
       AND EXISTS (
         SELECT 1 FROM Dish d JOIN Menu m ON m.id = d.menu_id
         WHERE d.id = DishImage.dish_id AND m.restaurant_id = $3
       )`,
      [dish_id, image_url, req.user.restaurant_id]
    );
    
    res.status(200).json({ message: 'Dish image removed successfully' });
  } catch (err) {
console.error('Error in POST /api/dish/image/remove:', err.stack || err);
    res.status(500).json({ error: 'Failed to remove dish image' });
  }
});



// ======================
// BULK OPERATIONS
// ======================

// Bulk add dishes to menu
router.post('/bulk_add', authenticateToken, async (req, res) => {
  console.log('POST /api/dish/bulk_add - Request received');
  console.log('Request body:', req.body);
  
  const { menu_id, dishes } = req.body;

  if (!menu_id || !dishes || !Array.isArray(dishes)) {
    return res.status(400).json({ error: 'Menu ID and dishes array are required' });
  }

  try {
    await db.withTransaction(async (client) => {
      const { rows: menus } = await client.query(
        'SELECT id FROM Menu WHERE id = $1 AND restaurant_id = $2',
        [menu_id, req.user.restaurant_id]
      );
      if (menus.length === 0) throw Object.assign(new Error('Menu not found'), { code: 'NOT_FOUND' });

      for (const dish of dishes) {
        const { name, description, price, section_id } = dish;
        if (!name || !section_id) {
          throw new Error('Each dish must have name and section_id');
        }

        const insertedDish = await client.query(
          `INSERT INTO Dish (name, description, price, section_id, menu_id)
           SELECT $1, $2, $3, s.id, m.id
           FROM Section s JOIN Menu m ON m.id = $5
           WHERE s.id = $4 AND s.restaurant_id = $6 AND m.restaurant_id = $6`,
          [name, description, price, section_id, menu_id, req.user.restaurant_id]
        );
        if (insertedDish.rowCount === 0) {
          throw Object.assign(new Error('Invalid section'), { code: 'INVALID_SECTION' });
        }
      }
    });

    res.status(201).json({ message: `${dishes.length} dishes added successfully` });
  } catch (err) {
    console.error('Error in POST /api/dish/bulk_add:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Menu not found' });
    if (err.code === 'INVALID_SECTION') return res.status(400).json({ error: 'Invalid section' });
    res.status(500).json({ error: 'Failed to bulk add dishes' });
  }
});



module.exports = router;
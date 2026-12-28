const express = require('express');
const router = express.Router();
const db = require('../db');
const streamifier = require('streamifier');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { authenticateToken } = require('../middleware/auth');

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}


// Get current active menu (today's menu)
router.get('/current', async (req, res) => {
  console.log('=== GET /api/menu/current - Request received ===');

  try {
    // Get current date in server's local time (YYYY-MM-DD)
    const today = new Date();
    const todayLocalStr = today.toLocaleDateString('en-CA');
    console.log(`Server's local date: ${todayLocalStr}`);

    // First get ALL menus with formatted dates
    const { rows: allMenus } = await db.query(`
      SELECT
        id,
        name,
        date,
        restaurant_id,
        TO_CHAR(date, 'YYYY-MM-DD') as formatted_date
      FROM Menu
      ORDER BY date DESC
    `);

    console.log(`Total menus in database: ${allMenus.length}`);
    console.log('Menu dates in database:',
      allMenus.map(m => m.formatted_date).join(', '));

    if (allMenus.length === 0) {
      console.log('❌ No menus found in database');
      return res.status(404).json({ error: 'Menu not found' });
    }

    // Find today's menu (exact date match)
    const todayMenu = allMenus.find(menu =>
      menu.formatted_date === todayLocalStr
    );

    // Fallback to most recent menu if today's not found
    const currentMenu = todayMenu || allMenus[0];
    console.log('Selected menu:', {
      id: currentMenu.id,
      name: currentMenu.name,
      date: currentMenu.date,
      formatted_date: currentMenu.formatted_date,
      is_todays_menu: !!todayMenu,
      is_fallback: !todayMenu
    });

    // Get full menu with dishes
    const dishesSql = `
      SELECT
        s.id as section_id,
        s.name as section_name,
        d.id as dish_id,
        d.name as dish_name,
        d.description,
        d.price,
        di.image_url
      FROM Section s
      JOIN Menu m ON m.id = $1 AND s.restaurant_id = m.restaurant_id
      LEFT JOIN Dish d ON s.id = d.section_id AND d.menu_id = $1
      LEFT JOIN DishImage di ON d.id = di.dish_id
      ORDER BY s.name, d.name
    `;

    const { rows: dishesRows } = await db.query(dishesSql, [currentMenu.id]);
    console.log(`Found ${dishesRows.length} dish records`);

    // Organize dishes by sections
    const sections = {};
    let totalDishes = 0;

    dishesRows.forEach(row => {
      if (!sections[row.section_id]) {
        sections[row.section_id] = {
          id: row.section_id,
          name: row.section_name,
          dishes: []
        };
      }

      if (row.dish_id) {
        const existingDish = sections[row.section_id].dishes.find(
          d => d.id === row.dish_id
        );

        if (!existingDish) {
          sections[row.section_id].dishes.push({
            id: row.dish_id,
            name: row.dish_name,
            description: row.description,
            price: row.price,
            images: row.image_url ? [row.image_url] : []
          });
          totalDishes++;
        } else if (row.image_url) {
          existingDish.images.push(row.image_url);
        }
      }
    });

    console.log(`Organized into ${Object.keys(sections).length} sections with ${totalDishes} dishes`);

    // Build final response
    const response = {
      id: currentMenu.id,
      name: currentMenu.name,
      date: currentMenu.date,
      sections: Object.values(sections),
      meta: {
        is_todays_menu: !!todayMenu,
        is_fallback: !todayMenu,
        server_date: todayLocalStr,
        menu_date: currentMenu.formatted_date
      }
    };

    console.log('✅ Successfully returning current menu');
    res.status(200).json(response);

  } catch (err) {
    console.error('❌ Error in GET /api/menu/current:', err);
    console.error(err.stack);
    res.status(500).json({ error: 'Failed to fetch current menu' });
  }
});

// ======================
// ADVANCED FEATURES
// ======================

// Get menu suggestions based on popular items
router.get('/menuSuggestions', authenticateToken, async (req, res) => {
  console.log('GET /api/menu/menuSuggestions - Request received');


  try {
    const sql = `
      SELECT
        d.name, d.description, d.price, s.name as section_name,
        COUNT(oi.dish_id) as order_frequency,
        AVG(d.price) OVER (PARTITION BY s.id) as avg_section_price
      FROM Dish d
      JOIN Section s ON d.section_id = s.id
      JOIN OrderItem oi ON d.id = oi.dish_id
      JOIN OrderTable o ON oi.order_id = o.id
      JOIN Menu m ON m.id = d.menu_id
      WHERE  o.status = 'served'
        AND o.created_at >= NOW() - INTERVAL '30 days'
        AND o.restaurant_id = $1 AND m.restaurant_id = $1
      GROUP BY d.id, s.id, s.name
      HAVING COUNT(oi.dish_id) >= 5
      ORDER BY order_frequency DESC, s.name
      LIMIT 20
    `;

    const { rows } = await db.query(sql, [req.user.restaurant_id]);

    res.status(200).json({
      message: 'Menu suggestions based on last 30 days',
      suggestions: rows
    });
  } catch (err) {
    console.error('Error in GET /api/menu/menu_suggestions:', err);
    res.status(500).json({ error: 'Failed to fetch menu suggestions' });
  }
});



// ======================
// MENU MANAGEMENT
// ======================

// Create a new menu
router.post('/add', authenticateToken, async (req, res) => {
  console.log('POST /api/menu/add - Request received');
  console.log('Request body:', req.body);

  const { name, date } = req.body;

  if (!name || !date ) {
    return res.status(400).json({ error: 'Name and date are required' });
  }

  try {
    const sql = 'INSERT INTO Menu (name, date, restaurant_id) VALUES ($1, $2, $3) RETURNING id';
    const result = await db.query(sql, [name, date, req.user.restaurant_id]);

    if (result.rows.length === 0) {
      throw new Error('Failed to create menu - no ID returned');
    }

    res.status(201).json({
      message: 'Menu created successfully',
      menu_id: result.rows[0].id
    });
  } catch (err) {
    console.error('Error in POST /api/menu/add:', err);
    if (err.code === '23505') {
      res.status(409).json({ error: 'Menu for this date already exists' });
    } else {
      res.status(500).json({ error: 'Failed to create menu' });
    }
  }
});

// Get all menus for a restaurant
router.get('/allMenus', authenticateToken, async (req, res) => {
  console.log('GET /api/menu/allMenus - Request received');

  try {
    const sql = 'SELECT * FROM Menu WHERE restaurant_id = $1 ORDER BY date DESC';
    const { rows } = await db.query(sql, [req.user.restaurant_id]);

    res.status(200).json(rows);
  } catch (err) {
    console.error('Error in GET /api/menu/allMenus:', err);
    res.status(500).json({ error: 'Failed to fetch menus' });
  }
});

// Get specific menu
router.get('/:menu_id', async (req, res) => {
  console.log('GET /api/menu/:menu_id - Request received');

  const { menu_id } = req.params;

  try {
    const sql = 'SELECT id, name, date FROM Menu WHERE id = $1';
    const { rows } = await db.query(sql, [menu_id]);

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Menu not found' });
    }

    res.status(200).json(rows[0]);
  } catch (err) {
    console.error('Error in GET /api/menu/:menu_id:', err);
    res.status(500).json({ error: 'Failed to fetch menu' });
  }
});

// Update menu
router.post('/modify', authenticateToken, async (req, res) => {
  console.log('POST /api/restaurants/menu/modify - Request received');
  console.log('Request body:', req.body);

  const { menu_id, name, date } = req.body;

  if (!menu_id || !name || !date) {
    return res.status(400).json({ error: 'Menu ID, name and date are required' });
  }

  try {
    const result = await db.query(
      'UPDATE Menu SET name = $1, date = $2 WHERE id = $3 AND restaurant_id = $4',
      [name, date, menu_id, req.user.restaurant_id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Menu not found' });

    res.status(200).json({ message: 'Menu updated successfully' });
  } catch (err) {
    console.error('Error in POST /api/menu/modify:', err);
    res.status(500).json({ error: 'Failed to update menu' });
  }
});

// Delete menu
router.post('/delete', authenticateToken, async (req, res) => {
  console.log('POST /api/menu/delete - Request received');
  console.log('Request body:', req.body);

  const { menu_id } = req.body;

  if (!menu_id) {
    return res.status(400).json({ error: 'Menu ID is required' });
  }

  let client;
  try {
    const cloudinary = req.app.get('cloudinary');

    // Start transaction for data consistency
    client = await db.connect();
    await client.query('BEGIN');

    const { rows: ownedMenus } = await client.query(
      'SELECT id FROM Menu WHERE id = $1 AND restaurant_id = $2 FOR UPDATE',
      [menu_id, req.user.restaurant_id]
    );
    if (ownedMenus.length === 0) {
      await client.query('ROLLBACK');
      client.release();
      client = null;
      return res.status(404).json({ error: 'Menu not found' });
    }

    // 1. Get all dishes in this owned menu
    const { rows: dishes } = await client.query(
      'SELECT id FROM Dish WHERE menu_id = $1',
      [menu_id]
    );
    console.log(`Found ${dishes.length} dishes to delete for menu ${menu_id}`);

    // 2. Delete all dish images (both from storage and database)
    for (const dish of dishes) {
      // Get all images for this dish
      const { rows: images } = await client.query('SELECT * FROM DishImage WHERE dish_id = $1', [dish.id]);

      for (const image of images) {
        // Delete from Cloudinary
        if (image.public_id) {
          try {
            await cloudinary.uploader.destroy(image.public_id);
            console.log(`Deleted image from Cloudinary: ${image.public_id}`);
          } catch (cloudinaryErr) {
            console.warn(`Failed to delete from Cloudinary: ${image.public_id}`, cloudinaryErr);
          }
        }

        // Delete local file
        if (image.local_filename && fs.existsSync(image.local_filename)) {
          try {
            fs.unlinkSync(image.local_filename);
            console.log(`Deleted local file: ${image.local_filename}`);
          } catch (fsErr) {
            console.warn(`Failed to delete local file: ${image.local_filename}`, fsErr);
          }
        }
      }

      // Delete image records from database
      await client.query('DELETE FROM DishImage WHERE dish_id = $1', [dish.id]);
    }

    // 3. Delete all dishes in this menu
    await client.query('DELETE FROM Dish WHERE menu_id = $1', [menu_id]);
    console.log(`Deleted ${dishes.length} dishes for menu ${menu_id}`);

    // 4. Finally delete the menu itself
    await client.query('DELETE FROM Menu WHERE id = $1 AND restaurant_id = $2', [menu_id, req.user.restaurant_id]);
    console.log(`Deleted menu ${menu_id}`);

    // Commit transaction
    await client.query('COMMIT');
    client.release();
    client = null;

    res.status(200).json({
      message: 'Menu deleted successfully',
      deleted_dishes: dishes.length
    });
  } catch (err) {
    // Rollback transaction on error
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      client = null;
    }
    console.error('Error in POST /api/menu/delete:', err);
    res.status(500).json({ error: 'Failed to delete menu' });
  }
});


// ======================
// UTILITY FUNCTIONS
// ======================

// Get full menu with dishes organized by sections
router.get('/:menu_id/full', async (req, res) => {
  console.log('GET /api/menu/:menu_id/full - Request received');

  const { menu_id } = req.params;

  try {
    // Get menu info
    const menuSql = 'SELECT id, name, date, restaurant_id FROM Menu WHERE id = $1';
    const { rows: menuRows } = await db.query(menuSql, [menu_id]);

    if (menuRows.length === 0) {
      return res.status(404).json({ error: 'Menu not found' });
    }

    // Get dishes organized by sections with images
    const dishesSql = `
      SELECT
        s.id as section_id, s.name as section_name,
        d.id as dish_id, d.name as dish_name, d.description, d.price,
        di.image_url
      FROM Section s
      JOIN Menu m ON m.id = $1 AND s.restaurant_id = m.restaurant_id
      LEFT JOIN Dish d ON s.id = d.section_id AND d.menu_id = $1
      LEFT JOIN DishImage di ON d.id = di.dish_id
      ORDER BY s.name, d.name
    `;
    const { rows: dishesRows } = await db.query(dishesSql, [menu_id]);

    // Organize dishes by sections
    const sections = {};
    dishesRows.forEach(row => {
      if (!sections[row.section_id]) {
        sections[row.section_id] = {
          id: row.section_id,
          name: row.section_name,
          dishes: []
        };
      }

      if (row.dish_id) {
        const existingDish = sections[row.section_id].dishes.find(
          d => d.id === row.dish_id
        );

        if (!existingDish) {
          sections[row.section_id].dishes.push({
            id: row.dish_id,
            name: row.dish_name,
            description: row.description,
            price: row.price,
            images: row.image_url ? [row.image_url] : []
          });
        } else if (row.image_url) {
          existingDish.images.push(row.image_url);
        }
      }
    });

    const { restaurant_id, ...publicMenu } = menuRows[0];
    const fullMenu = {
      ...publicMenu,
      sections: Object.values(sections)
    };

    res.status(200).json(fullMenu);
  } catch (err) {
    console.error('Error in GET /api/menu/:menu_id/full:', err);
    res.status(500).json({ error: 'Failed to fetch full menu' });
  }
});



// ======================
// BULK OPERATIONS
// ======================

// Add this new endpoint to your menu router (menu.js)

// Create menu from existing with modifications
router.post('/create-from-existing', authenticateToken, async (req, res) => {
  console.log('POST /api/menu/create-from-existing - Request received');
  console.log('Request body:', req.body);

  const { name, date, dishes } = req.body;

  if (!name || !date || !dishes) {
    return res.status(400).json({ error: 'Name, date, and dishes are required' });
  }

  let client;
  try {
    client = await db.connect();
    await client.query('BEGIN');

    // 1. Create the new menu
    const menuResult = await client.query(
      'INSERT INTO Menu (name, date, restaurant_id) VALUES ($1, $2, $3) RETURNING id',
      [name, date, req.user.restaurant_id]
    );
    const newMenuId = menuResult.rows[0].id;

    // 2. Get all sections for mapping categories
    const { rows: sections } = await client.query(
      'SELECT * FROM Section WHERE restaurant_id = $1',
      [req.user.restaurant_id]
    );
    const sectionMap = {};
    sections.forEach(section => {
      sectionMap[section.name] = section.id;
    });

    // 3. Process each dish
    let dishesCreated = 0;
    for (const dish of dishes) {
      // Map category to section_id
      const sectionId = sectionMap[dish.category];
      if (!sectionId) {
        console.warn(`Section not found for category: ${dish.category}`);
        continue;
      }

      // Insert the dish
      const dishResult = await client.query(
        `INSERT INTO Dish (name, description, price, section_id, menu_id)
         SELECT $1, $2, $3, s.id, m.id
         FROM Section s JOIN Menu m ON m.id = $5
         WHERE s.id = $4 AND s.restaurant_id = $6 AND m.restaurant_id = $6
         RETURNING id`,
        [dish.name, dish.description, dish.price, sectionId, newMenuId, req.user.restaurant_id]
      );

      if (dishResult.rows.length === 0) throw Object.assign(new Error('Invalid section'), { code: 'INVALID_SECTION' });
      const newDishId = dishResult.rows[0].id;

      // If dish has an image and it's not a new dish, we might want to copy the image
      // For now, we'll skip image copying as it's complex with different storage systems
      // You can implement image copying logic here if needed

      dishesCreated++;
    }

    await client.query('COMMIT');
    client.release();
    client = null;

    console.log(`✅ Successfully created menu with ${dishesCreated} dishes`);
    res.status(201).json({
      message: 'Menu created successfully from existing menu',
      menu_id: newMenuId,
      dishes_created: dishesCreated
    });

  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      client = null;
    }
    console.error('❌ Error in POST /api/menu/create-from-existing:', err);

    if (err.code === '23505') {
      res.status(409).json({ error: 'Menu for this date already exists' });
    } else {
      if (err.code === 'INVALID_SECTION') return res.status(400).json({ error: 'Invalid section' });
      res.status(500).json({ error: 'Failed to create menu from existing' });
    }
  }
});

// Alternative approach: Enhanced copy endpoint that supports modifications
router.post('/copy-with-modifications', authenticateToken, async (req, res) => {
  console.log('POST /api/menu/copy-with-modifications - Request received');
  console.log('Request body:', req.body);

  const { source_menu_id, new_date, new_name, dish_modifications, new_dishes } = req.body;

  if (!source_menu_id || !new_date) {
    return res.status(400).json({ error: 'Source menu ID and new date are required' });
  }

  let client;
  try {
    client = await db.connect();
    await client.query('BEGIN');

    // Get source menu info
    const { rows: sourceMenu } = await client.query(
      'SELECT * FROM Menu WHERE id = $1 AND restaurant_id = $2',
      [source_menu_id, req.user.restaurant_id]
    );
    if (sourceMenu.length === 0) {
      throw Object.assign(new Error('Source menu not found'), { code: 'NOT_FOUND' });
    }

    // Create new menu
    const menuName = new_name || `${sourceMenu[0].name} - Copy`;
    const newMenuResult = await client.query(
      'INSERT INTO Menu (name, date, restaurant_id) VALUES ($1, $2, $3) RETURNING id',
      [menuName, new_date, req.user.restaurant_id]
    );
    const new_menu_id = newMenuResult.rows[0].id;

    // Get original dishes
    const { rows: originalDishes } = await client.query('SELECT * FROM Dish WHERE menu_id = $1', [source_menu_id]);

    let dishesProcessed = 0;
    const modificationMap = {};

    // Create modification lookup map
    if (dish_modifications) {
      dish_modifications.forEach(mod => {
        modificationMap[mod.original_dish_id] = mod;
      });
    }

    // Process original dishes with modifications
    for (const dish of originalDishes) {
      const modification = modificationMap[dish.id];

      // Skip if dish is marked for deletion
      if (modification && modification.action === 'delete') {
        continue;
      }

      // Apply modifications or use original data
      const dishData = modification && modification.action === 'modify' ? {
        name: modification.name || dish.name,
        description: modification.description || dish.description,
        price: modification.price || dish.price,
        section_id: modification.section_id || dish.section_id
      } : {
        name: dish.name,
        description: dish.description,
        price: dish.price,
        section_id: dish.section_id
      };

      const insertedDish = await client.query(
        `INSERT INTO Dish (name, description, price, section_id, menu_id)
         SELECT $1, $2, $3, s.id, m.id
         FROM Section s JOIN Menu m ON m.id = $5
         WHERE s.id = $4 AND s.restaurant_id = $6 AND m.restaurant_id = $6`,
        [dishData.name, dishData.description, dishData.price, dishData.section_id, new_menu_id, req.user.restaurant_id]
      );
      if (insertedDish.rowCount === 0) throw Object.assign(new Error('Invalid section'), { code: 'INVALID_SECTION' });

      dishesProcessed++;
    }

    // Add new dishes
    if (new_dishes && new_dishes.length > 0) {
      // Get sections for mapping
      const { rows: sections } = await client.query(
        'SELECT * FROM Section WHERE restaurant_id = $1',
        [req.user.restaurant_id]
      );
      const sectionMap = {};
      sections.forEach(section => {
        sectionMap[section.name] = section.id;
      });

      for (const newDish of new_dishes) {
        const sectionId = sectionMap[newDish.category] || sectionMap[Object.keys(sectionMap)[0]];

        const insertedDish = await client.query(
          `INSERT INTO Dish (name, description, price, section_id, menu_id)
           SELECT $1, $2, $3, s.id, m.id
           FROM Section s JOIN Menu m ON m.id = $5
           WHERE s.id = $4 AND s.restaurant_id = $6 AND m.restaurant_id = $6`,
          [newDish.name, newDish.description, newDish.price, sectionId, new_menu_id, req.user.restaurant_id]
        );
        if (insertedDish.rowCount === 0) throw Object.assign(new Error('Invalid section'), { code: 'INVALID_SECTION' });

        dishesProcessed++;
      }
    }

    await client.query('COMMIT');
    client.release();
    client = null;

    res.status(201).json({
      message: 'Menu copied with modifications successfully',
      new_menu_id,
      dishes_processed: dishesProcessed
    });

  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      client = null;
    }
    console.error('Error in POST /api/menu/copy-with-modifications:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Source menu not found' });
    if (err.code === 'INVALID_SECTION') return res.status(400).json({ error: 'Invalid section' });
    res.status(500).json({ error: 'Failed to copy menu with modifications' });
  }
});

// Copy menu to new date
router.post('/copy', authenticateToken, async (req, res) => {
  console.log('POST /api/menu/copy - Request received');
  console.log('Request body:', req.body);

  const { source_menu_id, new_date, new_name } = req.body;

  if (!source_menu_id || !new_date) {
    return res.status(400).json({ error: 'Source menu ID and new date are required' });
  }

  let client;
  try {
    client = await db.connect();
    await client.query('BEGIN');

    // Get source menu info
    const { rows: sourceMenu } = await client.query(
      'SELECT * FROM Menu WHERE id = $1 AND restaurant_id = $2',
      [source_menu_id, req.user.restaurant_id]
    );
    if (sourceMenu.length === 0) {
      throw Object.assign(new Error('Source menu not found'), { code: 'NOT_FOUND' });
    }

    // Create new menu
    const menuName = new_name || `${sourceMenu[0].name} - Copy`;
    const newMenuResult = await client.query(
      'INSERT INTO Menu (name, date, restaurant_id) VALUES ($1, $2, $3) RETURNING id',
      [menuName, new_date, req.user.restaurant_id]
    );
    const new_menu_id = newMenuResult.rows[0].id;

    // Copy all dishes
    const { rows: dishes } = await client.query(
      'SELECT * FROM Dish WHERE menu_id = $1',
      [source_menu_id]
    );
    for (const dish of dishes) {
      const insertedDish = await client.query(
        `INSERT INTO Dish (name, description, price, section_id, menu_id)
         SELECT $1, $2, $3, s.id, m.id
         FROM Section s JOIN Menu m ON m.id = $5
         WHERE s.id = $4 AND s.restaurant_id = $6 AND m.restaurant_id = $6`,
        [dish.name, dish.description, dish.price, dish.section_id, new_menu_id, req.user.restaurant_id]
      );
      if (insertedDish.rowCount === 0) throw Object.assign(new Error('Invalid section'), { code: 'INVALID_SECTION' });
    }

    await client.query('COMMIT');
    client.release();
    client = null;

    res.status(201).json({
      message: 'Menu copied successfully',
      new_menu_id,
      dishes_copied: dishes.length
    });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      client = null;
    }
    console.error('Error in POST /api/menu/copy:', err);
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Source menu not found' });
    if (err.code === 'INVALID_SECTION') return res.status(400).json({ error: 'Invalid section' });
    res.status(500).json({ error: 'Failed to copy menu' });
  }
});



module.exports = router;
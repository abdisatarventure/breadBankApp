import { Router, Response } from 'express';
import { getPool, sql } from '../config/db';
import { AuthRequest } from '../middleware/auth';

const router = Router();

const THEMES = ['original', 'black', 'midnight', 'gold', 'light', 'brown', 'sage', 'pink'];

// GET /api/settings — per-user UI preferences (theme + dashboard tracked category).
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const result = await getPool().request()
      .input('u', sql.Int, req.userId)
      .query(`SELECT setting_key, setting_value FROM app_settings
              WHERE user_id = @u AND setting_key IN ('theme', 'tracked_category')`);
    const map = new Map((result.recordset as { setting_key: string; setting_value: string }[])
      .map((r) => [r.setting_key, r.setting_value]));
    const theme = map.get('theme');
    res.json({
      theme: theme && THEMES.includes(theme) ? theme : 'original',
      trackedCategory: map.get('tracked_category') ?? null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

// PUT /api/settings/tracked-category  { category: string | null }
// The category spotlighted on the dashboard tracker tile. null/'' clears it.
router.put('/tracked-category', async (req: AuthRequest, res: Response) => {
  try {
    const { category } = req.body as { category?: unknown };
    const pool = getPool();

    if (category === null || category === '' || category === undefined) {
      await pool.request().input('u', sql.Int, req.userId)
        .query(`DELETE FROM app_settings WHERE user_id = @u AND setting_key = 'tracked_category'`);
      res.json({ trackedCategory: null });
      return;
    }
    if (typeof category !== 'string' || category.length > 100) {
      res.status(400).json({ error: 'category must be a string' });
      return;
    }
    // Only allow a real category the user can see (their own, or a system one).
    const ok = await pool.request()
      .input('u', sql.Int, req.userId).input('c', sql.NVarChar(100), category)
      .query(`SELECT TOP 1 1 AS ok FROM categories WHERE name = @c AND (user_id = @u OR user_id IS NULL)`);
    if (ok.recordset.length === 0) {
      res.status(400).json({ error: 'Unknown category.' });
      return;
    }
    await pool.request()
      .input('u', sql.Int, req.userId)
      .input('v', sql.NVarChar(100), category)
      .query(`
        MERGE app_settings AS t
        USING (SELECT @u AS user_id, 'tracked_category' AS setting_key) AS s
          ON t.user_id = s.user_id AND t.setting_key = s.setting_key
        WHEN MATCHED THEN UPDATE SET setting_value = @v
        WHEN NOT MATCHED THEN INSERT (user_id, setting_key, setting_value) VALUES (@u, 'tracked_category', @v);
      `);
    res.json({ trackedCategory: category });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save tracked category' });
  }
});

// PUT /api/settings/theme  { theme: 'original' | 'gold' | 'light' }
router.put('/theme', async (req: AuthRequest, res: Response) => {
  try {
    const { theme } = req.body as { theme?: unknown };
    if (typeof theme !== 'string' || !THEMES.includes(theme)) {
      res.status(400).json({ error: `theme must be one of: ${THEMES.join(', ')}` });
      return;
    }
    await getPool().request()
      .input('u', sql.Int, req.userId)
      .input('v', sql.NVarChar(50), theme)
      .query(`
        MERGE app_settings AS t
        USING (SELECT @u AS user_id, 'theme' AS setting_key) AS s
          ON t.user_id = s.user_id AND t.setting_key = s.setting_key
        WHEN MATCHED THEN UPDATE SET setting_value = @v
        WHEN NOT MATCHED THEN INSERT (user_id, setting_key, setting_value) VALUES (@u, 'theme', @v);
      `);
    res.json({ theme });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save theme' });
  }
});

export default router;

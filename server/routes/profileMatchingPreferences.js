import express from 'express';
import pool from '../db.js';
import authenticateToken from '../middleware/auth.js';

const router = express.Router();

const fields = {
  discoverable: 'collaborator_discoverable',
  match_skills: 'collaborator_match_skills',
  match_interests: 'collaborator_match_interests',
  match_selected_repos: 'collaborator_match_selected_repos',
  interests: 'collaborator_interests',
  looking_for: 'collaborator_looking_for',
};

const responseFields = `collaborator_discoverable AS discoverable,
  collaborator_match_skills AS match_skills,
  collaborator_match_interests AS match_interests,
  collaborator_match_selected_repos AS match_selected_repos,
  collaborator_interests AS interests,
  collaborator_looking_for AS looking_for`;

router.get('/', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${responseFields} FROM profiles WHERE user_id = $1`,
      [req.userId]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Profile not found' });
    return res.json({ preferences: result.rows[0] });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to fetch matching preferences' });
  }
});

router.put('/', authenticateToken, async (req, res) => {
  const updates = [];
  const values = [];
  const body = req.body ?? {};
  for (const key of ['discoverable', 'match_skills', 'match_interests', 'match_selected_repos']) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== 'boolean') return res.status(400).json({ error: `${key} must be a boolean` });
      updates.push(`${fields[key]} = $${values.push(body[key])}`);
    }
  }
  if (body.interests !== undefined) {
    if (!Array.isArray(body.interests) || body.interests.length > 20 || body.interests.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 80)) {
      return res.status(400).json({ error: 'interests must be up to 20 non-empty strings of at most 80 characters' });
    }
    const interests = [...new Map(body.interests.map((item) => [item.trim().toLocaleLowerCase(), item.trim()])).values()];
    updates.push(`${fields.interests} = $${values.push(interests)}`);
  }
  if (body.looking_for !== undefined) {
    if (body.looking_for !== null && (typeof body.looking_for !== 'string' || body.looking_for.trim().length > 500)) {
      return res.status(400).json({ error: 'looking_for must be a string of at most 500 characters or null' });
    }
    updates.push(`${fields.looking_for} = $${values.push(typeof body.looking_for === 'string' ? body.looking_for.trim() || null : null)}`);
  }
  if (!updates.length) return res.status(400).json({ error: 'No valid preferences provided to update' });
  values.push(req.userId);
  try {
    const result = await pool.query(
      `UPDATE profiles SET ${updates.join(', ')} WHERE user_id = $${values.length} RETURNING ${responseFields}`,
      values
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Profile not found' });
    return res.json({ preferences: result.rows[0] });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to update matching preferences' });
  }
});

export default router;

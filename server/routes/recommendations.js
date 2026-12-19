import express from 'express';
import pool from '../db.js';
import authenticateToken from '../middleware/auth.js';
import { rankCollaborators } from '../services/collaboratorMatcher.js';

const router = express.Router();
const MAX_RECOMMENDATION_CANDIDATES = 50;

router.get('/collaborators', authenticateToken, async (req, res) => {
  if (process.env.COLLABORATOR_MATCHING_ENABLED !== 'true') {
    return res.json({ feature_enabled: false, opted_in: false, ai_used: false, recommendations: [] });
  }

  try {
    const viewerResult = await pool.query(
      `SELECT user_id, skills, collaborator_discoverable, collaborator_match_skills,
              collaborator_match_interests, collaborator_match_selected_repos,
              collaborator_interests, collaborator_looking_for
       FROM profiles WHERE user_id = $1`,
      [req.userId]
    );
    if (viewerResult.rows.length === 0) return res.status(404).json({ error: 'Profile not found' });
    const viewer = viewerResult.rows[0];
    if (!viewer.collaborator_discoverable) {
      return res.json({ feature_enabled: true, opted_in: false, ai_used: false, recommendations: [] });
    }

    const parsedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(parsedLimit) ? Math.min(10, Math.max(1, parsedLimit)) : 5;
    const candidateResult = await pool.query(
      `SELECT p.user_id, p.username, p.skills, p.collaborator_match_skills,
              p.collaborator_match_interests, p.collaborator_match_selected_repos,
              p.collaborator_interests, p.collaborator_looking_for
       FROM profiles p
       WHERE p.collaborator_discoverable = TRUE
         AND p.user_id <> $1
         AND NOT EXISTS (
           SELECT 1 FROM collaborator_recommendation_feedback f
           WHERE f.viewer_user_id = $1 AND f.candidate_user_id = p.user_id
             AND f.feedback_type = 'hidden'
         )
         AND NOT EXISTS (
           SELECT 1 FROM follows f
           WHERE f.follower_id = $1 AND f.followed_id = p.user_id
         )
       ORDER BY md5(p.user_id::text || ':' || $1::text)
       LIMIT $2`,
      [req.userId, MAX_RECOMMENDATION_CANDIDATES]
    );
    const candidates = candidateResult.rows;
    if (!candidates.length) {
      return res.json({ feature_enabled: true, opted_in: true, ai_used: false, recommendations: [] });
    }

    const userIds = [req.userId, ...candidates.map(candidate => candidate.user_id)];
    const repositoriesResult = await pool.query(
      `SELECT user_id, full_name, html_url, description, language
       FROM collaborator_selected_repositories
       WHERE user_id = ANY($1::int[])
       ORDER BY selected_at DESC`,
      [userIds]
    );
    const repositoriesByUser = new Map();
    for (const repository of repositoriesResult.rows) {
      const key = String(repository.user_id);
      if (!repositoriesByUser.has(key)) repositoriesByUser.set(key, []);
      repositoriesByUser.get(key).push(repository);
    }

    const feedbackResult = await pool.query(
      `SELECT candidate_user_id, feedback_type
       FROM collaborator_recommendation_feedback
       WHERE viewer_user_id = $1 AND candidate_user_id = ANY($2::int[])
         AND feedback_type IN ('useful', 'not_relevant')`,
      [req.userId, candidates.map(candidate => candidate.user_id)]
    );
    const feedbackByCandidate = new Map(feedbackResult.rows.map(row => [String(row.candidate_user_id), row.feedback_type]));
    const ranked = await rankCollaborators({ viewer, candidates, repositoriesByUser, feedbackByCandidate, limit });

    return res.json({ feature_enabled: true, opted_in: true, ...ranked });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to load collaborator recommendations' });
  }
});

router.put('/collaborators/:candidateUserId/feedback', authenticateToken, async (req, res) => {
  if (process.env.COLLABORATOR_MATCHING_ENABLED !== 'true') {
    return res.status(503).json({ error: 'Collaborator recommendations are not available yet' });
  }
  const candidateUserId = Number(req.params.candidateUserId);
  const feedbackType = req.body?.feedback;
  const validFeedback = ['useful', 'not_relevant', 'hidden'];
  if (!Number.isSafeInteger(candidateUserId) || candidateUserId <= 0 || candidateUserId === req.userId) {
    return res.status(400).json({ error: 'Invalid candidate user ID' });
  }
  if (!validFeedback.includes(feedbackType)) {
    return res.status(400).json({ error: 'feedback must be useful, not_relevant, or hidden' });
  }

  try {
    const candidate = await pool.query('SELECT 1 FROM profiles WHERE user_id = $1', [candidateUserId]);
    if (candidate.rows.length === 0) return res.status(404).json({ error: 'Candidate profile not found' });
    await pool.query(
      `INSERT INTO collaborator_recommendation_feedback (viewer_user_id, candidate_user_id, feedback_type)
       VALUES ($1, $2, $3)
       ON CONFLICT (viewer_user_id, candidate_user_id)
       DO UPDATE SET feedback_type = EXCLUDED.feedback_type, updated_at = now()`,
      [req.userId, candidateUserId, feedbackType]
    );
    return res.json({ feedback: feedbackType });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to save recommendation feedback' });
  }
});

export default router;

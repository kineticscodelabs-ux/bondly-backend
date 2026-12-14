const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { uploadAny } = require('../middleware/upload');
const { uploadMediaFile } = require('../utils/cloudMedia');
const { rankGroupsForUser } = require('../utils/mlEngine');

const router = express.Router();

router.get('/', authMiddleware, (req, res) => {
  const groups = db.prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS memberCount,
      EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id = g.id AND gm.user_id = ?) AS isMember
    FROM groups g
    ORDER BY g.created_at DESC
  `).all(req.userId);
  const ranked = rankGroupsForUser(
    req.userId,
    groups.map((g) => ({ ...g, isMember: !!g.isMember }))
  );
  res.json({ groups: ranked });
});

router.post('/', authMiddleware, (req, res) => {
  const name = (req.body.name || '').trim();
  const description = (req.body.description || '').trim();
  if (!name) return res.status(400).json({ error: 'Group name is required' });

  const id = uuidv4();
  const now = Date.now();
  db.prepare(`
    INSERT INTO groups (id, name, description, creator_id, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, name, description, req.userId, now);

  db.prepare(`
    INSERT INTO group_members (group_id, user_id, role, joined_at)
    VALUES (?, ?, 'admin', ?)
  `).run(id, req.userId, now);

  const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
  res.status(201).json({ group: { ...group, memberCount: 1, isMember: true } });
});

router.post('/:groupId/join', authMiddleware, (req, res) => {
  const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.groupId);
  if (!group) return res.status(404).json({ error: 'Group not found' });

  const existing = db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(group.id, req.userId);
  if (existing) {
    db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(group.id, req.userId);
    return res.json({ isMember: false });
  }
  db.prepare('INSERT INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
    group.id, req.userId, 'member', Date.now()
  );
  res.json({ isMember: true });
});

router.get('/:groupId/messages', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT gm.*, u.name AS sender_name, u.username AS sender_username, u.avatar AS sender_avatar
    FROM group_messages gm
    JOIN users u ON u.id = gm.sender_id
    WHERE gm.group_id = ?
    ORDER BY gm.created_at ASC
    LIMIT 100
  `).all(req.params.groupId);

  const messages = rows.map((r) => ({
    ...r,
    poll_options: r.poll_options ? JSON.parse(r.poll_options) : [],
    poll_votes: r.poll_votes ? JSON.parse(r.poll_votes) : {}
  }));
  res.json({ messages });
});

router.post('/:groupId/messages', authMiddleware, uploadAny.single('media'), async (req, res) => {
  try {
    const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.groupId);
    if (!group) return res.status(404).json({ error: 'Group not found' });

    // Auto-join on message if not already member
    db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
      group.id, req.userId, 'member', Date.now()
    );

    const content = (req.body.content || '').trim();
    const pollQuestion = (req.body.pollQuestion || '').trim();
    const pollOptions = Array.isArray(req.body.pollOptions)
      ? req.body.pollOptions.map((o) => String(o).trim()).filter(Boolean)
      : [];

    let mediaUrl = '';
    let mediaType = '';
    let fileName = '';
    if (req.file) {
      const uploaded = await uploadMediaFile(req.file);
      mediaUrl = uploaded.url;
      mediaType = uploaded.mediaType;
      fileName = req.file.originalname || '';
    }

    if (!content && !mediaUrl && (!pollQuestion || pollOptions.length < 2)) {
      return res.status(400).json({ error: 'Message, media, or valid poll (2+ options) required' });
    }

    const id = uuidv4();
    const now = Date.now();
    db.prepare(`
      INSERT INTO group_messages (id, group_id, sender_id, content, media_url, media_type, file_name, poll_question, poll_options, poll_votes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
    `).run(
      id, group.id, req.userId, content, mediaUrl, mediaType, fileName, pollQuestion,
      pollOptions.length ? JSON.stringify(pollOptions) : '', now
    );

    const row = db.prepare(`
      SELECT gm.*, u.name AS sender_name, u.username AS sender_username, u.avatar AS sender_avatar
      FROM group_messages gm
      JOIN users u ON u.id = gm.sender_id
      WHERE gm.id = ?
    `).get(id);

    const msg = {
      ...row,
      poll_options: row.poll_options ? JSON.parse(row.poll_options) : [],
      poll_votes: {}
    };

    req.app.get('io')?.to(`group:${group.id}`).emit('group:message', msg);
    res.status(201).json({ message: msg });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Failed to send group message' });
  }
});

router.post('/:groupId/polls/:messageId/vote', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM group_messages WHERE id = ? AND group_id = ?').get(
    req.params.messageId, req.params.groupId
  );
  if (!row || !row.poll_question) return res.status(404).json({ error: 'Poll not found' });

  const optionIndex = Number(req.body.optionIndex);
  const options = JSON.parse(row.poll_options || '[]');
  if (Number.isNaN(optionIndex) || optionIndex < 0 || optionIndex >= options.length) {
    return res.status(400).json({ error: 'Invalid option' });
  }

  const votes = JSON.parse(row.poll_votes || '{}');
  votes[req.userId] = optionIndex;
  db.prepare('UPDATE group_messages SET poll_votes = ? WHERE id = ?').run(JSON.stringify(votes), row.id);

  req.app.get('io')?.to(`group:${row.group_id}`).emit('group:poll_update', {
    messageId: row.id,
    poll_votes: votes
  });
  res.json({ messageId: row.id, poll_votes: votes });
});

module.exports = router;

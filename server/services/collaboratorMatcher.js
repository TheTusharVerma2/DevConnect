import { getEmbeddings } from './embeddingsProvider.js';

const SEMANTIC_SHARED_THRESHOLD = 0.70;
const SEMANTIC_GOAL_THRESHOLD = 0.42;
const MAX_CANDIDATES = 50;

function cleanText(value, max = 500) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, max);
}

function splitSkills(value) {
  const values = String(value || '').split(/[,;|\n]/).map(item => cleanText(item, 80)).filter(Boolean);
  const seen = new Set();
  return values.filter(item => {
    const key = item.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 15);
}

function toSignals(profile, repositories = []) {
  const interests = profile.collaborator_match_interests
    ? (Array.isArray(profile.collaborator_interests) ? profile.collaborator_interests : []).map(item => cleanText(item, 80)).filter(Boolean)
    : [];
  const skills = profile.collaborator_match_skills ? splitSkills(profile.skills) : [];
  const projects = profile.collaborator_match_selected_repos
    ? repositories.slice(0, 10).map(repo => ({
        full_name: cleanText(repo.full_name, 200),
        html_url: repo.html_url,
        description: cleanText(repo.description, 300),
        language: cleanText(repo.language, 80),
      }))
    : [];
  const topics = [
    ...interests.slice(0, 4).map(text => ({ kind: 'interest', text })),
    ...projects.slice(0, 2).map(repo => ({
      kind: 'project',
      text: cleanText([repo.full_name, repo.language, repo.description].filter(Boolean).join(' '), 500),
      label: repo.full_name,
    })),
  ].filter(topic => topic.text);
  return {
    interests,
    skills,
    topics,
    projects,
    lookingFor: cleanText(profile.collaborator_looking_for, 500),
    skillsText: skills.join(', '),
  };
}

function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || !left.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (!leftNorm || !rightNorm) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function bestRelatedTopics(leftTopics, rightTopics, embeddings) {
  let best = null;
  for (const left of leftTopics) {
    const leftVector = embeddings.get(left.text);
    if (!leftVector) continue;
    for (const right of rightTopics) {
      const rightVector = embeddings.get(right.text);
      if (!rightVector) continue;
      const similarity = cosineSimilarity(leftVector, rightVector);
      if (!best || similarity > best.similarity) best = { left, right, similarity };
    }
  }
  return best && best.similarity >= SEMANTIC_SHARED_THRESHOLD ? best : null;
}

function bestGoalSkillMatch(goal, skills, embeddings) {
  if (!goal || !skills.length) return null;
  const goalVector = embeddings.get(goal);
  if (goalVector) {
    let best = null;
    for (const skill of skills) {
      const skillVector = embeddings.get(skill);
      if (!skillVector) continue;
      const similarity = cosineSimilarity(goalVector, skillVector);
      if (!best || similarity > best.similarity) best = { skill, similarity };
    }
    if (best && best.similarity >= SEMANTIC_GOAL_THRESHOLD) return best;
  }
  const goalWords = new Set(goal.toLowerCase().split(/[^a-z0-9+#.]+/).filter(word => word.length > 2));
  const skill = skills.find(item => [...goalWords].some(word => item.toLowerCase().includes(word)));
  return skill ? { skill, similarity: 0.5, exact: true } : null;
}

function exactSharedInterests(left, right) {
  const rightByKey = new Map(right.map(value => [value.toLowerCase(), value]));
  return left.filter(value => rightByKey.has(value.toLowerCase())).map(value => ({
    viewer: value,
    candidate: rightByKey.get(value.toLowerCase()),
  }));
}

function uniqueSkills(values, against) {
  const seen = new Set(against.map(value => value.toLowerCase()));
  return values.filter(value => !seen.has(value.toLowerCase())).slice(0, 3);
}

function explanationFor(evidence) {
  const sentences = [];
  if (evidence.shared_interests.length) {
    sentences.push('You both list ' + evidence.shared_interests[0].viewer + '.');
  } else if (evidence.related_topics) {
    if (evidence.related_topics.left.kind === 'interest' && evidence.related_topics.right.kind === 'interest') {
      sentences.push('Your interest in ' + evidence.related_topics.left.text + ' is related to their interest in ' + evidence.related_topics.right.text + '.');
    } else {
      sentences.push('Your interests or selected project themes are related.');
    }
  }
  if (evidence.goal_skill_match?.reciprocal) {
    sentences.push('They are looking for ' + evidence.goal_skill_match.goal + ', and you bring ' + evidence.goal_skill_match.skill + '.');
  } else if (evidence.goal_skill_match) {
    sentences.push('You are looking for ' + evidence.goal_skill_match.goal + ', and they list ' + evidence.goal_skill_match.skill + '.');
  } else if (evidence.complementary_skills.length) {
    const viewerSkill = evidence.viewer_skills[0];
    const candidateSkill = evidence.complementary_skills[0];
    if (viewerSkill) sentences.push('You bring ' + viewerSkill + '; they bring ' + candidateSkill + '.');
    else sentences.push('They bring ' + candidateSkill + ' experience.');
  }
  return sentences.slice(0, 2).join(' ');
}

export async function rankCollaborators({ viewer, candidates, repositoriesByUser, feedbackByCandidate, limit = 5 }) {
  const viewerRepositories = repositoriesByUser.get(String(viewer.user_id)) || [];
  const viewerSignals = toSignals(viewer, viewerRepositories);
  const candidateSignals = new Map();
  const embeddingInputs = [];
  const addInputs = signals => {
    embeddingInputs.push(...signals.topics.map(topic => topic.text));
    if (signals.skillsText) embeddingInputs.push(signals.skillsText);
    if (signals.lookingFor) embeddingInputs.push(signals.lookingFor);
  };
  addInputs(viewerSignals);

  const considered = candidates.slice(0, MAX_CANDIDATES).map(candidate => {
    const signals = toSignals(candidate, repositoriesByUser.get(String(candidate.user_id)) || []);
    candidateSignals.set(String(candidate.user_id), signals);
    addInputs(signals);
    return candidate;
  });

  let embeddings = new Map();
  let aiUsed = false;
  try {
    const result = await getEmbeddings(embeddingInputs);
    embeddings = result.embeddings;
    aiUsed = result.enabled && embeddings.size > 0;
  } catch (err) {
    console.warn('Collaborator embeddings unavailable; using explicit signal matching:', err.message);
  }

  const ranked = considered.map(candidate => {
    const signals = candidateSignals.get(String(candidate.user_id));
    const sharedInterests = exactSharedInterests(viewerSignals.interests, signals.interests);
    const relatedTopics = bestRelatedTopics(viewerSignals.topics, signals.topics, embeddings);
    const viewerGoalFit = bestGoalSkillMatch(viewerSignals.lookingFor, signals.skills, embeddings);
    const candidateGoalFit = bestGoalSkillMatch(signals.lookingFor, viewerSignals.skills, embeddings);
    const complementarySkills = uniqueSkills(signals.skills, viewerSignals.skills);
    const viewerOnlySkills = uniqueSkills(viewerSignals.skills, signals.skills);
    const goalFit = viewerGoalFit || (candidateGoalFit ? { ...candidateGoalFit, reciprocal: true } : null);
    const sharedScore = sharedInterests.length
      ? Math.min(1, 0.55 + sharedInterests.length * 0.15)
      : relatedTopics ? Math.max(0, relatedTopics.similarity) : 0;
    let complementScore = goalFit ? Math.max(0.45, goalFit.similarity) : 0;
    if (!goalFit && complementarySkills.length) complementScore = Math.min(0.65, 0.35 + complementarySkills.length * 0.1);
    const evidence = {
      shared_interests: sharedInterests.slice(0, 3),
      related_topics: relatedTopics ? {
        viewer: relatedTopics.left.text,
        candidate: relatedTopics.right.text,
        left: relatedTopics.left,
        right: relatedTopics.right,
      } : null,
      viewer_skills: viewerOnlySkills,
      complementary_skills: complementarySkills,
      goal_skill_match: goalFit ? { goal: goalFit.reciprocal ? signals.lookingFor : viewerSignals.lookingFor, skill: goalFit.skill, reciprocal: Boolean(goalFit.reciprocal) } : null,
    };
    if (!sharedScore && !complementScore) return null;
    let score = (sharedScore * 0.55) + (complementScore * 0.45);
    const feedback = feedbackByCandidate.get(String(candidate.user_id)) || null;
    if (feedback === 'useful') score += 0.08;
    if (feedback === 'not_relevant') score -= 0.15;
    return {
      user_id: candidate.user_id,
      username: candidate.username,
      skills: signals.skills.slice(0, 5),
      projects: signals.projects.slice(0, 2).map(project => ({
        name: project.full_name,
        url: project.html_url,
        description: project.description,
        language: project.language,
      })),
      feedback,
      score: Math.max(0, score),
      evidence: {
        shared_interests: evidence.shared_interests,
        related_topics: evidence.related_topics ? { viewer: evidence.related_topics.viewer, candidate: evidence.related_topics.candidate } : null,
        viewer_skills: evidence.viewer_skills,
        complementary_skills: evidence.complementary_skills,
        goal_skill_match: evidence.goal_skill_match,
      },
      explanation: explanationFor(evidence),
    };
  }).filter(Boolean);

  ranked.sort((left, right) => right.score - left.score || left.username.localeCompare(right.username));
  return {
    ai_used: aiUsed,
    recommendations: ranked.slice(0, limit).map(({ score, ...recommendation }) => recommendation),
  };
}

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiRequest } from '@/lib/api';

export default function CollaboratorRecommendations() {
  const [recommendations, setRecommendations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [optedIn, setOptedIn] = useState(true);
  const [featureEnabled, setFeatureEnabled] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyAction, setBusyAction] = useState({});

  async function loadRecommendations() {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest('/recommendations/collaborators?limit=5');
      setFeatureEnabled(data.feature_enabled !== false);
      setOptedIn(data.opted_in !== false);
      setRecommendations(data.recommendations || []);
    } catch (err) {
      setError(err.message || 'Could not load collaborator recommendations.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadRecommendations();
  }, []);

  async function handleFeedback(candidate, feedback) {
    const key = String(candidate.user_id);
    setBusyAction(current => ({ ...current, [key]: feedback }));
    setError('');
    setNotice('');
    try {
      await apiRequest('/recommendations/collaborators/' + encodeURIComponent(key) + '/feedback', {
        method: 'PUT',
        body: JSON.stringify({ feedback }),
      });
      if (feedback === 'hidden') {
        setRecommendations(current => current.filter(item => String(item.user_id) !== key));
        setNotice('Suggestion hidden.');
      } else {
        setRecommendations(current => current.map(item =>
          String(item.user_id) === key ? { ...item, feedback } : item
        ));
        setNotice(feedback === 'useful' ? 'Thanks. We’ll use this feedback.' : 'Thanks. We’ll show fewer similar suggestions.');
      }
    } catch (err) {
      setError(err.message || 'Could not save your feedback.');
    } finally {
      setBusyAction(current => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  async function handleFollow(candidate) {
    const key = String(candidate.user_id);
    setBusyAction(current => ({ ...current, [key]: 'follow' }));
    setError('');
    setNotice('');
    try {
      await apiRequest('/profile/' + encodeURIComponent(candidate.username) + '/follow', { method: 'POST' });
      setRecommendations(current => current.filter(item => String(item.user_id) !== key));
      setNotice('You are now following @' + candidate.username + '.');
    } catch (err) {
      setError(err.message || 'Could not follow this developer.');
    } finally {
      setBusyAction(current => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  return (
    <section className="mb-8" aria-labelledby="collaborator-recommendations-title" aria-busy={loading}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h2 id="collaborator-recommendations-title" className="text-lg font-bold text-white">People you might build with</h2>
          <p className="text-xs text-slate-400 mt-1">Developers matched from the signals they chose to share.</p>
        </div>
        <Link href="/profile/edit" className="text-xs text-blue-400 hover:text-blue-300 whitespace-nowrap">
          Matching settings
        </Link>
      </div>

      {notice && <p className="text-xs text-emerald-300 mb-3" role="status">{notice}</p>}
      {error && (
        <div className="glass-card rounded-xl p-3 mb-3 border border-amber-900/60" role="alert">
          <p className="text-xs text-amber-200">{error}</p>
          <button onClick={loadRecommendations} className="text-xs text-blue-400 hover:text-blue-300 mt-2">Try again</button>
        </div>
      )}

      {loading ? (
        <div className="glass-card rounded-xl p-5 text-sm text-slate-400">Finding potential collaborators…</div>
      ) : !featureEnabled ? (
        <div className="glass-card rounded-xl p-5 border border-slate-800">
          <p className="text-sm font-medium text-slate-200">Collaborator recommendations are not available yet.</p>
          <p className="text-xs text-slate-400 mt-1">The feature will appear here when it is enabled.</p>
        </div>
      ) : !optedIn ? (
        <div className="glass-card rounded-xl p-5 border border-slate-800">
          <p className="text-sm font-medium text-slate-200">Turn on collaborator discovery to see recommendations.</p>
          <p className="text-xs text-slate-400 mt-1">You choose which skills, interests, and projects can be used.</p>
          <Link href="/profile/edit" className="inline-flex mt-3 text-xs font-semibold text-blue-400 hover:text-blue-300">
            Set matching preferences
          </Link>
        </div>
      ) : recommendations.length === 0 ? (
        error ? null : (
          <div className="glass-card rounded-xl p-5 border border-slate-800">
            <p className="text-sm text-slate-300">No strong matches yet.</p>
            <p className="text-xs text-slate-500 mt-1">Add a few interests or collaboration goals to help find developers with shared interests or complementary skills.</p>
          </div>
        )
      ) : (
        <div className="grid gap-3">
          {recommendations.map(candidate => {
            const key = String(candidate.user_id);
            const action = busyAction[key];
            return (
              <article key={key} className="glass-card rounded-2xl p-4 border border-slate-800">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={'/profile/' + encodeURIComponent(candidate.username)} className="text-sm font-semibold text-slate-100 hover:text-blue-400">
                      @{candidate.username}
                    </Link>
                    {candidate.explanation && <p className="text-xs text-slate-300 leading-relaxed mt-1.5">{candidate.explanation}</p>}
                  </div>
                  <Link href={'/profile/' + encodeURIComponent(candidate.username)} className="text-xs text-blue-400 hover:text-blue-300 whitespace-nowrap">
                    View profile
                  </Link>
                </div>

                {candidate.skills?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-3" aria-label="Matching skills">
                    {candidate.skills.map(skill => (
                      <span key={skill} className="rounded-full bg-slate-800 px-2 py-1 text-[10px] text-slate-300">{skill}</span>
                    ))}
                  </div>
                )}

                {candidate.projects?.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    {candidate.projects.map(project => (
                      <a key={project.name} href={project.url} target="_blank" rel="noreferrer" className="block text-xs text-slate-300 hover:text-blue-300">
                        <span className="font-medium">{project.name}</span>
                        {project.language && <span className="text-slate-500"> · {project.language}</span>}
                        {project.description && <span className="block text-[10px] text-slate-500 mt-0.5">{project.description}</span>}
                      </a>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-slate-800/80">
                  <button
                    onClick={() => handleFollow(candidate)}
                    disabled={Boolean(action)}
                    className="gradient-button rounded-lg px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                  >
                    {action === 'follow' ? 'Following…' : 'Follow'}
                  </button>
                  <button onClick={() => handleFeedback(candidate, 'useful')} disabled={Boolean(action)} aria-pressed={candidate.feedback === 'useful'} className="rounded-lg px-2.5 py-1.5 text-[11px] text-slate-400 hover:text-emerald-300 disabled:opacity-50 aria-pressed:text-emerald-300">
                    Useful
                  </button>
                  <button onClick={() => handleFeedback(candidate, 'not_relevant')} disabled={Boolean(action)} aria-pressed={candidate.feedback === 'not_relevant'} className="rounded-lg px-2.5 py-1.5 text-[11px] text-slate-400 hover:text-amber-300 disabled:opacity-50 aria-pressed:text-amber-300">
                    Not relevant
                  </button>
                  <button onClick={() => handleFeedback(candidate, 'hidden')} disabled={Boolean(action)} className="ml-auto rounded-lg px-2.5 py-1.5 text-[11px] text-slate-500 hover:text-red-300 disabled:opacity-50">
                    Hide
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

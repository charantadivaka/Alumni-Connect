import { useState, useEffect, useMemo } from 'react';
import { matchService } from '../../services/matchService';
import { slotService } from '../../services/mentorshipService';

/**
 * Searchable Mentor (+ optional live Time Slot) picker.
 * Replaces raw 24-char MongoDB ObjectId copy-pasting across Mentorship, Interview, and Referral forms.
 */
const AlumniSelector = ({
  alumniId,
  onSelectAlumni,
  slotId,
  onSelectSlot,
  slotFilterType = null, // 'Mentorship' | 'MockInterview' | null
}) => {
  const [alumniList, setAlumniList] = useState([]);
  const [loadingAlumni, setLoadingAlumni] = useState(true);
  const [search, setSearch] = useState('');

  const [slots, setSlots] = useState([]);
  const [loadingSlots, setLoadingSlots] = useState(false);

  useEffect(() => {
    let cancelled = false;
    matchService.getDirectory({ limit: 100 })
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : (res?.alumni || []);
        setAlumniList(list);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoadingAlumni(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!slotFilterType || !alumniId) {
      setSlots([]);
      return;
    }
    let cancelled = false;
    setLoadingSlots(true);
    slotService.getForAlumni(alumniId)
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : [];
        setSlots(list.filter(s => s.type === 'Both' || s.type === slotFilterType));
      })
      .catch(() => { if (!cancelled) setSlots([]); })
      .finally(() => { if (!cancelled) setLoadingSlots(false); });
    return () => { cancelled = true; };
  }, [alumniId, slotFilterType]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return alumniList;
    return alumniList.filter(a =>
      a.name?.toLowerCase().includes(q) ||
      a.company?.toLowerCase().includes(q) ||
      a.designation?.toLowerCase().includes(q) ||
      (a.skills || []).some(s => s.toLowerCase().includes(q))
    );
  }, [alumniList, search]);

  return (
    <>
      <div className="form-group">
        <label className="form-label">Search & Select Alumni *</label>
        <input
          type="text"
          className="form-input"
          placeholder="Filter by name, company, role, or skill..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          style={{ marginBottom: 8 }}
        />
        <select
          className="form-input"
          required
          value={alumniId}
          onChange={e => {
            const id = e.target.value;
            const found = alumniList.find(a => a._id === id) || null;
            onSelectAlumni(id, found);
            if (onSelectSlot) onSelectSlot('');
          }}
          disabled={loadingAlumni}
        >
          <option value="">
            {loadingAlumni
              ? 'Loading alumni directory...'
              : filtered.length === 0
                ? 'No matching alumni found'
                : '— Choose an alumni mentor —'}
          </option>
          {filtered.map(a => (
            <option key={a._id} value={a._id}>
              {a.name}
              {a.designation ? ` — ${a.designation}` : ''}
              {a.company ? ` @ ${a.company}` : ''}
            </option>
          ))}
        </select>
      </div>

      {slotFilterType && alumniId && (
        <div className="form-group">
          <label className="form-label">Available Time Slot (optional)</label>
          <select
            className="form-input"
            value={slotId || ''}
            onChange={e => onSelectSlot && onSelectSlot(e.target.value)}
            disabled={loadingSlots}
          >
            <option value="">
              {loadingSlots
                ? 'Checking available slots...'
                : slots.length === 0
                  ? 'No pre-scheduled slots (request flexible time)'
                  : '— Optional: Pick an available slot —'}
            </option>
            {slots.map(s => (
              <option key={s._id} value={s._id}>
                📅 {new Date(s.date).toLocaleDateString()} at {s.startTime} ({s.duration} min)
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
};

export default AlumniSelector;

"""Multi-layer phonetic-lexical retrieval and global monotonic lyric alignment."""
from __future__ import annotations

from dataclasses import dataclass
import math
import unicodedata

from .han_fold import fold_han_variants
from .phonetics import (
    AlignmentUnit,
    PreparedLyric,
    detect_dominant_script,
    encode_text_units,
    korean_syllable_similarity,
    preprocess_lyric_line,
    unit_similarity,
)


MIN_SEGMENT_DURATION_MS = 120
MAX_INTRA_LINE_GAP_MS = 4_500
MAX_PEAKS_PER_LINE = 24


@dataclass(frozen=True)
class TimedWord:
    text: str
    start: float
    end: float
    probability: float = 1.0


@dataclass(frozen=True, slots=True)
class _StreamAtom:
    unit: AlignmentUnit
    word_index: int
    start_ms: int
    end_ms: int
    probability: float
    is_word_start: bool
    is_word_end: bool


@dataclass(frozen=True, slots=True)
class _PreparedLine:
    line_index: int
    line_id: str
    prepared: PreparedLyric
    core_units: tuple[AlignmentUnit, ...]
    full_units: tuple[AlignmentUnit, ...]
    canonical_key: str

    @property
    def unit_count(self) -> int:
        return len(self.core_units)

    @property
    def total_weight(self) -> float:
        return sum(u.weight for u in self.core_units) or 1.0


@dataclass(frozen=True, slots=True)
class _LineCandidate:
    line_index: int
    start_atom: int
    end_atom: int
    start_ms: int
    end_ms: int
    combined_similarity: float
    surface_similarity: float
    word_probability: float
    matched_units: int
    total_units: int
    tier: str = "primary"

    @property
    def confidence(self) -> float:
        base = 0.72 * self.combined_similarity + 0.28 * max(self.surface_similarity, self.combined_similarity * 0.88)
        return min(1.0, base * (0.75 + 0.25 * self.word_probability))


def normalize_text(value: str) -> str:
    """Fold CJK variants, width, and case into a compact alphanumeric key."""
    normalized = fold_han_variants(unicodedata.normalize("NFKC", value)).lower()
    return "".join(character for character in normalized if character.isalnum())


def _edit_distance(left: str, right: str) -> int:
    if not left:
        return len(right)
    if not right:
        return len(left)
    previous = list(range(len(right) + 1))
    for left_index, left_character in enumerate(left, start=1):
        current = [left_index]
        for right_index, right_character in enumerate(right, start=1):
            current.append(
                min(
                    current[-1] + 1,
                    previous[right_index] + 1,
                    previous[right_index - 1] + (left_character != right_character),
                )
            )
        previous = current
    return previous[-1]


def similarity(left: str, right: str) -> float:
    """Dual-aware string similarity supporting CJK variants and phonetic reading."""
    norm_left = normalize_text(left)
    norm_right = normalize_text(right)
    if not norm_left and not norm_right:
        return 1.0
    if not norm_left or not norm_right:
        return 0.0
    longest = max(len(norm_left), len(norm_right), 1)
    literal = 1.0 - _edit_distance(norm_left, norm_right) / longest
    if literal >= 0.999:
        return 1.0

    hint = detect_dominant_script([left, right])
    left_units = encode_text_units(left, language_hint=hint)
    right_units = encode_text_units(right, language_hint=hint)
    if not left_units or not right_units:
        return literal
    comb, _ = _global_unit_alignment_score(left_units, right_units)
    return max(literal, comb)


def _global_unit_alignment_score(
    left: tuple[AlignmentUnit, ...],
    right: tuple[AlignmentUnit, ...],
) -> tuple[float, float]:
    n, m = len(left), len(right)
    if not n or not m:
        return 0.0, 0.0
    prev_cost = [0.0] * (m + 1)
    prev_surf = [0.0] * (m + 1)
    for j in range(1, m + 1):
        prev_cost[j] = prev_cost[j - 1] + right[j - 1].weight
    for i in range(1, n + 1):
        u = left[i - 1]
        curr_cost = [prev_cost[0] + u.weight] + [0.0] * m
        curr_surf = [0.0] * (m + 1)
        for j in range(1, m + 1):
            v = right[j - 1]
            comb_sim, surf_sim = unit_similarity(u, v)
            step_weight = 0.5 * (u.weight + v.weight)
            c_sub = prev_cost[j - 1] + (1.0 - comb_sim) * step_weight
            c_del = prev_cost[j] + u.weight
            c_ins = curr_cost[j - 1] + v.weight
            if c_sub <= c_del and c_sub <= c_ins:
                curr_cost[j] = c_sub
                curr_surf[j] = prev_surf[j - 1] + surf_sim * step_weight
            elif c_del <= c_ins:
                curr_cost[j] = c_del
                curr_surf[j] = prev_surf[j]
            else:
                curr_cost[j] = c_ins
                curr_surf[j] = curr_surf[j - 1]
        prev_cost, prev_surf = curr_cost, curr_surf

    denom = max(sum(u.weight for u in left), sum(v.weight for v in right), 1e-6)
    return (
        max(0.0, min(1.0, 1.0 - prev_cost[m] / denom)),
        max(0.0, min(1.0, prev_surf[m] / denom)),
    )


def _prepare_lines(lines: list[dict], language_hint: str | None) -> list[_PreparedLine]:
    prepared_list: list[_PreparedLine] = []
    for idx, line in enumerate(lines):
        raw_text = str(line.get("text", ""))
        line_id = str(line.get("id", idx))
        prep = preprocess_lyric_line(raw_text)
        if prep.is_metadata:
            prepared_list.append(_PreparedLine(idx, line_id, prep, (), (), ""))
            continue
        core_units = encode_text_units(prep.core, language_hint=language_hint)
        full_units = (
            encode_text_units(prep.full, language_hint=language_hint)
            if prep.full and prep.full != prep.core
            else core_units
        )
        if not core_units and full_units:
            core_units = full_units
        canonical_key = "|".join(f"{u.kind}:{u.surface}:{u.phonetic}" for u in core_units)
        prepared_list.append(_PreparedLine(idx, line_id, prep, core_units, full_units, canonical_key))
    return prepared_list


def _build_stream_atoms(words: list[TimedWord], language_hint: str | None) -> list[_StreamAtom]:
    atoms: list[_StreamAtom] = []
    for word_idx, word in enumerate(words):
        units = encode_text_units(word.text, language_hint=language_hint)
        if not units:
            continue
        start_ms = max(0, round(float(word.start) * 1000))
        end_ms = max(start_ms, round(float(word.end) * 1000))
        prob = max(0.0, min(1.0, float(word.probability)))
        total_span = max(1, sum(max(1, u.char_span) for u in units))
        duration = max(0, end_ms - start_ms)
        cursor_span = 0
        count = len(units)
        for u_idx, unit in enumerate(units):
            next_span = cursor_span + max(1, unit.char_span)
            a_start = start_ms + round(duration * cursor_span / total_span) if u_idx > 0 else start_ms
            a_end = start_ms + round(duration * next_span / total_span) if u_idx + 1 < count else end_ms
            cursor_span = next_span
            atoms.append(
                _StreamAtom(
                    unit=unit,
                    word_index=word_idx,
                    start_ms=a_start,
                    end_ms=max(a_start, a_end),
                    probability=prob,
                    is_word_start=(u_idx == 0),
                    is_word_end=(u_idx + 1 == count),
                )
            )

    # Cross-word Korean liaison across tight adjacent Hangul tokens (<= 350ms gap)
    if len(atoms) >= 2:
        for idx in range(len(atoms) - 1):
            left = atoms[idx]
            right = atoms[idx + 1]
            if (
                left.unit.kind == "ko"
                and right.unit.kind == "ko"
                and left.word_index != right.word_index
                and right.start_ms - left.end_ms <= 350
            ):
                merged = encode_text_units(left.unit.surface + right.unit.surface, language_hint="ko")
                if len(merged) == 2:
                    atoms[idx] = _StreamAtom(
                        merged[0], left.word_index, left.start_ms, left.end_ms,
                        left.probability, left.is_word_start, left.is_word_end,
                    )
                    atoms[idx + 1] = _StreamAtom(
                        merged[1], right.word_index, right.start_ms, right.end_ms,
                        right.probability, right.is_word_start, right.is_word_end,
                    )
    return atoms


def _build_atom_prefix_probs(atoms: list[_StreamAtom]) -> list[float]:
    prefix = [0.0]
    acc = 0.0
    for atom in atoms:
        acc += atom.probability
        prefix.append(acc)
    return prefix


@dataclass(frozen=True, slots=True)
class _IndexedStream:
    atoms: list[_StreamAtom]
    prob_prefix: list[float]
    gap_breaks: list[bool]
    unique_units: list[AlignmentUnit]
    unit_to_uid: dict[AlignmentUnit, int]
    atom_uids: list[int]
    atom_weights: list[float]


def _index_stream(atoms: list[_StreamAtom]) -> _IndexedStream:
    m_len = len(atoms)
    prob_prefix = _build_atom_prefix_probs(atoms)
    gap_breaks = [False] * (m_len + 1)
    for j in range(2, m_len + 1):
        if atoms[j - 1].start_ms - atoms[j - 2].end_ms > MAX_INTRA_LINE_GAP_MS:
            gap_breaks[j] = True

    unique_units: list[AlignmentUnit] = []
    unit_to_uid: dict[AlignmentUnit, int] = {}
    atom_uids: list[int] = []
    atom_weights: list[float] = []
    for atom in atoms:
        u = atom.unit
        uid = unit_to_uid.get(u)
        if uid is None:
            uid = len(unique_units)
            unit_to_uid[u] = uid
            unique_units.append(u)
        atom_uids.append(uid)
        atom_weights.append(u.weight)

    return _IndexedStream(
        atoms=atoms,
        prob_prefix=prob_prefix,
        gap_breaks=gap_breaks,
        unique_units=unique_units,
        unit_to_uid=unit_to_uid,
        atom_uids=atom_uids,
        atom_weights=atom_weights,
    )


def _semi_global_recall_variant(
    line_index: int,
    units: tuple[AlignmentUnit, ...],
    atoms: list[_StreamAtom],
    prob_prefix: list[float],
    *,
    min_combined_sim: float,
    min_word_probability: float,
    sim_lookup: dict[AlignmentUnit, tuple[list[float], list[float]]] | None = None,
    atom_uids: list[int] | None = None,
    atom_weights: list[float] | None = None,
    gap_breaks: list[bool] | None = None,
    max_peaks: int = MAX_PEAKS_PER_LINE,
) -> list[_LineCandidate]:
    """Run Seller's semi-global DP in O(K * M) using pre-indexed integer similarity tables."""
    k_len = len(units)
    m_len = len(atoms)
    if not k_len or not m_len:
        return []

    if atom_uids is None or sim_lookup is None or atom_weights is None or gap_breaks is None:
        indexed = _index_stream(atoms)
        atom_uids = indexed.atom_uids
        atom_weights = indexed.atom_weights
        gap_breaks = indexed.gap_breaks
        n_unique = len(indexed.unique_units)
        sim_lookup = {}
        for u in dict.fromkeys(units):
            c_row = [0.0] * n_unique
            s_row = [0.0] * n_unique
            for uid, a_u in enumerate(indexed.unique_units):
                cs, ss = unit_similarity(u, a_u)
                c_row[uid] = cs
                s_row[uid] = ss
            sim_lookup[u] = (c_row, s_row)

    total_weight = sum(u.weight for u in units) or 1.0
    has_en = any(u.kind == "en" for u in units)
    ins_weights = [0.86 * w for w in atom_weights]

    prev_cost = [0.0] * (m_len + 1)
    prev_surf = [0.0] * (m_len + 1)
    prev_orig = list(range(m_len + 1))
    prev_matched = [0] * (m_len + 1)

    prev2_cost: list[float] | None = None
    prev2_surf: list[float] | None = None
    prev2_orig: list[int] | None = None
    prev2_matched: list[int] | None = None

    cum_del_weight = 0.0
    for k in range(1, k_len + 1):
        u = units[k - 1]
        u_weight = u.weight
        mismatch_penalty = 1.06 * u_weight
        prior_del_weight = cum_del_weight
        cum_del_weight += u_weight
        comb_row, surf_row = sim_lookup[u]
        allow_ins = k < k_len
        u_is_en = has_en and u.kind == "en"

        curr_cost = [cum_del_weight] + [0.0] * m_len
        curr_surf = [0.0] * (m_len + 1)
        curr_orig = [0] * (m_len + 1)
        curr_matched = [0] * (m_len + 1)

        for j in range(1, m_len + 1):
            jm1 = j - 1
            uid = atom_uids[jm1]
            broken = gap_breaks[j]

            # Option 1: Delete lyric unit u
            best_cost = prev_cost[j] + u_weight
            best_surf = prev_surf[j]
            best_orig = prev_orig[j]
            best_matched = prev_matched[j]

            # Option 2: Match / substitute u with atom[j - 1]
            comb_sim = comb_row[uid]
            if comb_sim > 0.0:
                step_cost = (1.0 - comb_sim) * u_weight
                surf_gain = surf_row[uid] * u_weight
                p_orig = prev_orig[jm1]
                if p_orig < jm1 and broken:
                    c_sub = prior_del_weight + step_cost
                    o_sub = jm1
                    s_sub = surf_gain
                    m_sub = 1
                else:
                    c_sub = prev_cost[jm1] + step_cost
                    o_sub = p_orig
                    s_sub = prev_surf[jm1] + surf_gain
                    m_sub = prev_matched[jm1] + 1

                if c_sub < best_cost - 1e-9 or (
                    c_sub <= best_cost + 1e-9 and o_sub > best_orig
                ):
                    best_cost = c_sub
                    best_surf = s_sub
                    best_orig = o_sub
                    best_matched = m_sub
            elif prev_matched[jm1] > 0 and not (prev_orig[jm1] < jm1 and broken):
                c_mismatch = prev_cost[jm1] + mismatch_penalty
                if c_mismatch < best_cost - 1e-9:
                    best_cost = c_mismatch
                    best_surf = prev_surf[jm1]
                    best_orig = prev_orig[jm1]
                    best_matched = prev_matched[jm1]

            # Options 3 & 4: English compound merges ("starlight" <-> "star" + "light")
            if u_is_en:
                a_unit = atoms[jm1].unit
                if j >= 2 and not broken and a_unit.kind == "en":
                    prev_atom = atoms[j - 2]
                    if prev_atom.unit.kind == "en" and prev_atom.unit.surface + a_unit.surface == u.surface:
                        if prev_orig[j - 2] < j - 2 and gap_breaks[jm1]:
                            c_cmp, o_cmp, s_cmp, m_cmp = prior_del_weight, j - 2, u_weight, 1
                        else:
                            c_cmp = prev_cost[j - 2]
                            o_cmp = prev_orig[j - 2]
                            s_cmp = prev_surf[j - 2] + u_weight
                            m_cmp = prev_matched[j - 2] + 1
                        if c_cmp < best_cost - 1e-9 or (c_cmp <= best_cost + 1e-9 and o_cmp > best_orig):
                            best_cost, best_surf, best_orig, best_matched = c_cmp, s_cmp, o_cmp, m_cmp

                if (
                    k >= 2
                    and prev2_cost is not None
                    and prev2_surf is not None
                    and prev2_orig is not None
                    and prev2_matched is not None
                    and units[k - 2].kind == "en"
                    and a_unit.kind == "en"
                ):
                    u_prev = units[k - 2]
                    if u_prev.surface + u.surface == a_unit.surface:
                        pair_w = u_prev.weight + u_weight
                        if prev2_orig[jm1] < jm1 and broken:
                            c_cmp2, o_cmp2, s_cmp2, m_cmp2 = prior_del_weight - u_prev.weight, jm1, pair_w, 2
                        else:
                            c_cmp2 = prev2_cost[jm1]
                            o_cmp2 = prev2_orig[jm1]
                            s_cmp2 = prev2_surf[jm1] + pair_w
                            m_cmp2 = prev2_matched[jm1] + 2
                        if c_cmp2 < best_cost - 1e-9 or (c_cmp2 <= best_cost + 1e-9 and o_cmp2 > best_orig):
                            best_cost, best_surf, best_orig, best_matched = c_cmp2, s_cmp2, o_cmp2, m_cmp2

            # Option 5: Insert extra ASR atom inside an active match
            if allow_ins and curr_matched[jm1] > 0 and not broken:
                c_ins = curr_cost[jm1] + ins_weights[jm1]
                if c_ins < best_cost - 1e-9:
                    best_cost = c_ins
                    best_surf = curr_surf[jm1]
                    best_orig = curr_orig[jm1]
                    best_matched = curr_matched[jm1]

            curr_cost[j] = best_cost
            curr_surf[j] = best_surf
            curr_orig[j] = best_orig
            curr_matched[j] = best_matched

        prev2_cost, prev2_surf, prev2_orig, prev2_matched = (
            prev_cost, prev_surf, prev_orig, prev_matched
        )
        prev_cost, prev_surf, prev_orig, prev_matched = (
            curr_cost, curr_surf, curr_orig, curr_matched
        )

    raw_candidates: list[_LineCandidate] = []
    max_span_atoms = max(8, round(k_len * 2.2))
    max_duration_ms = max(16_000, k_len * 1_650)
    cost_cutoff = total_weight * (1.0 - min_combined_sim) + 1e-9

    for j in range(1, m_len + 1):
        if prev_cost[j] > cost_cutoff:
            continue
        matched_count = prev_matched[j]
        start_atom = prev_orig[j]
        if matched_count <= 0 or start_atom >= j:
            continue
        if j - start_atom > max_span_atoms:
            continue

        # Fast local peak filter: skip j if j+1 shares the exact same origin and strictly better cost
        if j < m_len and prev_orig[j + 1] == start_atom and prev_cost[j + 1] < prev_cost[j] - 1e-9:
            continue

        end_atom = j
        while (
            end_atom > start_atom + 1
            and abs(prev_cost[end_atom] - prev_cost[end_atom - 1]) <= 1e-9
            and prev_orig[end_atom] == prev_orig[end_atom - 1]
        ):
            end_atom -= 1

        span_len = end_atom - start_atom
        comb_sim = max(0.0, min(1.0, 1.0 - prev_cost[end_atom] / total_weight))
        if comb_sim < min_combined_sim:
            continue

        word_prob = (prob_prefix[end_atom] - prob_prefix[start_atom]) / span_len
        if word_prob < min_word_probability:
            continue

        start_ms = atoms[start_atom].start_ms
        raw_end_ms = atoms[end_atom - 1].end_ms
        if raw_end_ms - start_ms > max_duration_ms:
            continue
        end_ms = max(start_ms + MIN_SEGMENT_DURATION_MS, raw_end_ms)
        surf_sim = max(0.0, min(1.0, prev_surf[end_atom] / total_weight))

        raw_candidates.append(
            _LineCandidate(
                line_index=line_index,
                start_atom=start_atom,
                end_atom=end_atom,
                start_ms=start_ms,
                end_ms=end_ms,
                combined_similarity=comb_sim,
                surface_similarity=surf_sim,
                word_probability=word_prob,
                matched_units=matched_count,
                total_units=k_len,
            )
        )

    return _nms_distinct_occurrences(raw_candidates, atoms, max_peaks=max_peaks)


def _nms_distinct_occurrences(
    candidates: list[_LineCandidate],
    atoms: list[_StreamAtom],
    *,
    max_peaks: int,
) -> list[_LineCandidate]:
    """Suppress overlapping sub-windows of the same vocal phrase while keeping all chorus repeats."""
    if not candidates:
        return []

    ranked = sorted(
        candidates,
        key=lambda c: (
            round(c.combined_similarity, 4),
            round(c.surface_similarity, 4),
            round(c.confidence, 4),
            int(atoms[c.start_atom].is_word_start) + int(atoms[c.end_atom - 1].is_word_end),
            -abs((c.end_atom - c.start_atom) - c.total_units),
        ),
        reverse=True,
    )

    kept: list[_LineCandidate] = []
    for cand in ranked:
        c_len = max(1, cand.end_atom - cand.start_atom)
        overlaps_existing = False
        for existing in kept:
            inter = min(cand.end_atom, existing.end_atom) - max(cand.start_atom, existing.start_atom)
            if inter > 0:
                e_len = max(1, existing.end_atom - existing.start_atom)
                if inter / min(c_len, e_len) >= 0.45:
                    overlaps_existing = True
                    break
        if not overlaps_existing:
            kept.append(cand)
            if len(kept) >= max_peaks:
                break

    return sorted(kept, key=lambda c: (c.start_atom, c.end_atom))


def _line_primary_threshold(unit_count: int, base_min_similarity: float) -> tuple[float, int]:
    """Adaptive similarity & minimum matched unit requirements by line length."""
    if unit_count <= 1:
        return max(0.95, base_min_similarity), 1
    if unit_count == 2:
        return max(0.86, base_min_similarity), 2
    if unit_count == 3:
        return max(0.75, base_min_similarity - 0.07), 2
    if unit_count == 4:
        return max(0.70, base_min_similarity - 0.12), 3
    return max(0.60, base_min_similarity - 0.18), max(3, math.ceil(unit_count * 0.52))


def _find_active_atom_slices(
    units: tuple[AlignmentUnit, ...],
    atom_uids: list[int],
    matching_uids: set[int],
    min_hits: int,
) -> list[tuple[int, int]]:
    """Prune atom regions where fewer than min_hits matching syllables exist in any window."""
    m_len = len(atom_uids)
    k_len = len(units)
    if m_len <= max(96, k_len * 6):
        return [(0, m_len)]

    window = max(8, math.ceil(k_len * 2.2) + 2)
    prefix = [0] * (m_len + 1)
    acc = 0
    for idx, uid in enumerate(atom_uids):
        if uid in matching_uids:
            acc += 1
        prefix[idx + 1] = acc

    if acc < min_hits:
        return []
    # If >65% of the entire song shares common chorus characters, skip slicing overhead and run one vectorized pass
    if acc > m_len * 0.65:
        return [(0, m_len)]

    pad = k_len + 3
    intervals: list[tuple[int, int]] = []
    max_start = max(1, m_len - window + 1)
    step = max(1, k_len // 2)
    for start in range(0, max_start, step):
        end = min(m_len, start + window)
        if prefix[end] - prefix[start] >= min_hits:
            s = max(0, start - pad)
            e = min(m_len, end + pad)
            if intervals and s <= intervals[-1][1]:
                intervals[-1] = (intervals[-1][0], max(intervals[-1][1], e))
            else:
                intervals.append((s, e))
    tail_start = max(0, m_len - window)
    if prefix[m_len] - prefix[tail_start] >= min_hits:
        s = max(0, tail_start - pad)
        if intervals and s <= intervals[-1][1]:
            intervals[-1] = (intervals[-1][0], m_len)
        else:
            intervals.append((s, m_len))
    return intervals


def _recall_sliced_variant(
    line_index: int,
    units: tuple[AlignmentUnit, ...],
    indexed: _IndexedStream,
    sim_lookup: dict[AlignmentUnit, tuple[list[float], list[float]]],
    *,
    min_combined_sim: float,
    min_word_probability: float,
    min_matched: int,
    max_peaks: int = MAX_PEAKS_PER_LINE,
) -> list[_LineCandidate]:
    unique_L = set(units)
    has_en = any(u.kind == "en" for u in unique_L)
    matching_uids: set[int] = set()
    for l_u in unique_L:
        c_row = sim_lookup[l_u][0]
        for uid, score in enumerate(c_row):
            if score > 0.0:
                matching_uids.add(uid)
    if has_en:
        for uid, a_u in enumerate(indexed.unique_units):
            if uid not in matching_uids and a_u.kind == "en":
                if any(
                    l_u.kind == "en" and (l_u.surface.startswith(a_u.surface) or l_u.surface.endswith(a_u.surface) or a_u.surface.startswith(l_u.surface))
                    for l_u in unique_L
                ):
                    matching_uids.add(uid)

    required_hits = max(1, min_matched - (1 if has_en else 0))
    slices = _find_active_atom_slices(units, indexed.atom_uids, matching_uids, required_hits)
    if not slices:
        return []
    if len(slices) == 1 and slices[0] == (0, len(indexed.atoms)):
        return _semi_global_recall_variant(
            line_index,
            units,
            indexed.atoms,
            indexed.prob_prefix,
            min_combined_sim=min_combined_sim,
            min_word_probability=min_word_probability,
            sim_lookup=sim_lookup,
            atom_uids=indexed.atom_uids,
            atom_weights=indexed.atom_weights,
            gap_breaks=indexed.gap_breaks,
            max_peaks=max_peaks,
        )

    gathered: list[_LineCandidate] = []
    for s_idx, e_idx in slices:
        sub_atoms = indexed.atoms[s_idx:e_idx]
        sub_gaps = [False, *[indexed.gap_breaks[g] for g in range(s_idx + 1, e_idx + 1)]]
        if len(sub_gaps) < len(sub_atoms) + 1:
            sub_gaps = [False] * (len(sub_atoms) + 1)
        else:
            sub_gaps = [False] + sub_gaps[:len(sub_atoms)]
            sub_gaps[1] = False
        sub_cands = _semi_global_recall_variant(
            line_index,
            units,
            sub_atoms,
            _build_atom_prefix_probs(sub_atoms),
            min_combined_sim=min_combined_sim,
            min_word_probability=min_word_probability,
            sim_lookup=sim_lookup,
            atom_uids=indexed.atom_uids[s_idx:e_idx],
            atom_weights=indexed.atom_weights[s_idx:e_idx],
            gap_breaks=[False, False, *[indexed.gap_breaks[g] for g in range(s_idx + 2, e_idx + 1)]][: len(sub_atoms) + 1],
            max_peaks=max_peaks,
        )
        for c in sub_cands:
            gathered.append(
                _LineCandidate(
                    line_index=c.line_index,
                    start_atom=s_idx + c.start_atom,
                    end_atom=s_idx + c.end_atom,
                    start_ms=c.start_ms,
                    end_ms=c.end_ms,
                    combined_similarity=c.combined_similarity,
                    surface_similarity=c.surface_similarity,
                    word_probability=c.word_probability,
                    matched_units=c.matched_units,
                    total_units=c.total_units,
                    tier=c.tier,
                )
            )
    return _nms_distinct_occurrences(gathered, indexed.atoms, max_peaks=max_peaks)


def _recall_primary_candidates(
    prepared_lines: list[_PreparedLine],
    atoms: list[_StreamAtom],
    prob_prefix: list[float],
    *,
    min_similarity: float,
    min_word_probability: float,
) -> dict[int, list[_LineCandidate]]:
    by_line: dict[int, list[_LineCandidate]] = {}
    indexed = _index_stream(atoms)
    n_unique_atoms = len(indexed.unique_units)

    # Precompute song-wide unique (lyric_unit -> unique_atom_unit) similarity table ONCE!
    all_lyric_units: set[AlignmentUnit] = set()
    for pline in prepared_lines:
        all_lyric_units.update(pline.core_units)
        all_lyric_units.update(pline.full_units)

    sim_lookup: dict[AlignmentUnit, tuple[list[float], list[float]]] = {}
    for l_u in all_lyric_units:
        c_row = [0.0] * n_unique_atoms
        s_row = [0.0] * n_unique_atoms
        for uid, a_u in enumerate(indexed.unique_units):
            cs, ss = unit_similarity(l_u, a_u)
            c_row[uid] = cs
            s_row[uid] = ss
        sim_lookup[l_u] = (c_row, s_row)

    repeat_counts: dict[tuple[tuple[AlignmentUnit, ...], tuple[AlignmentUnit, ...]], int] = {}
    for pline in prepared_lines:
        if pline.core_units:
            key = (pline.core_units, pline.full_units)
            repeat_counts[key] = repeat_counts.get(key, 0) + 1

    memo_peaks: dict[tuple[tuple[AlignmentUnit, ...], tuple[AlignmentUnit, ...]], list[_LineCandidate]] = {}

    for pline in prepared_lines:
        if not pline.core_units:
            continue
        cache_key = (pline.core_units, pline.full_units)
        cached = memo_peaks.get(cache_key)
        if cached is not None:
            by_line[pline.line_index] = [
                _LineCandidate(
                    line_index=pline.line_index,
                    start_atom=c.start_atom,
                    end_atom=c.end_atom,
                    start_ms=c.start_ms,
                    end_ms=c.end_ms,
                    combined_similarity=c.combined_similarity,
                    surface_similarity=c.surface_similarity,
                    word_probability=c.word_probability,
                    matched_units=c.matched_units,
                    total_units=c.total_units,
                    tier=c.tier,
                )
                for c in cached
            ]
            continue

        peak_cap = max(MAX_PEAKS_PER_LINE, repeat_counts.get(cache_key, 1) + 8)
        min_sim, min_matched = _line_primary_threshold(pline.unit_count, min_similarity)
        peaks = _recall_sliced_variant(
            pline.line_index,
            pline.core_units,
            indexed,
            sim_lookup,
            min_combined_sim=min_sim,
            min_word_probability=min_word_probability,
            min_matched=min_matched,
            max_peaks=peak_cap,
        )
        if pline.full_units and pline.full_units != pline.core_units:
            full_min_sim, full_min_matched = _line_primary_threshold(len(pline.full_units), min_similarity)
            full_peaks = _recall_sliced_variant(
                pline.line_index,
                pline.full_units,
                indexed,
                sim_lookup,
                min_combined_sim=full_min_sim,
                min_word_probability=min_word_probability,
                min_matched=full_min_matched,
                max_peaks=peak_cap,
            )
            full_peaks = [p for p in full_peaks if p.matched_units >= full_min_matched]
            peaks = [p for p in peaks if p.matched_units >= min_matched]
            peaks = _nms_distinct_occurrences(peaks + full_peaks, atoms, max_peaks=peak_cap)
        else:
            peaks = [p for p in peaks if p.matched_units >= min_matched]

        if pline.unit_count == 1:
            peaks = [p for p in peaks if p.surface_similarity >= 0.99]
        elif pline.unit_count == 2:
            peaks = [p for p in peaks if p.surface_similarity >= 0.50]

        memo_peaks[cache_key] = peaks
        if peaks:
            by_line[pline.line_index] = peaks
    return by_line


def _select_global_monotonic_skeleton(
    prepared_lines: list[_PreparedLine],
    candidates_by_line: dict[int, list[_LineCandidate]],
    atoms: list[_StreamAtom],
) -> list[_LineCandidate]:
    """Global monotonic sequence DP with chorus occurrence disambiguation and interlude immunity."""
    if not candidates_by_line:
        return []

    # Precompute cumulative vocal units across lyric lines (metadata lines contribute 0)
    lyric_unit_prefix = [0]
    acc_units = 0
    for pline in prepared_lines:
        acc_units += pline.unit_count
        lyric_unit_prefix.append(acc_units)

    # Occurrence rank statistics for repeated chorus / hook lines
    key_line_indices: dict[str, list[int]] = {}
    for pline in prepared_lines:
        if pline.canonical_key:
            key_line_indices.setdefault(pline.canonical_key, []).append(pline.line_index)

    pool: list[_LineCandidate] = []
    occurrence_bonus: list[float] = []
    for pline in prepared_lines:
        line_cands = candidates_by_line.get(pline.line_index)
        if not line_cands:
            continue
        repeats = key_line_indices.get(pline.canonical_key, [pline.line_index])
        repeat_count = len(repeats)
        strong_peaks = [c for c in line_cands if c.combined_similarity >= 0.72]
        peak_count = len(strong_peaks)

        for cand in line_cands:
            bonus = 0.0
            if repeat_count >= 2 and peak_count >= 2 and cand in strong_peaks:
                lyric_rank = repeats.index(pline.line_index) / max(1, repeat_count - 1)
                peak_rank = strong_peaks.index(cand) / max(1, peak_count - 1)
                bonus = 0.10 * (1.0 - abs(lyric_rank - peak_rank))
            elif len(prepared_lines) >= 4 and len(atoms) >= 8:
                # Mild global progression tie-breaker (does not affect 2-line order-reversal test)
                lyric_ratio = pline.line_index / max(1, len(prepared_lines) - 1)
                atom_ratio = cand.start_atom / max(1, len(atoms) - 1)
                bonus = 0.04 * (1.0 - abs(lyric_ratio - atom_ratio))
            pool.append(cand)
            occurrence_bonus.append(bonus)

    if not pool:
        return []

    # Group pool indices by matched lyric line rank so we check recent lines exactly
    # and use a prefix-maximum over end_atom for distant (> 14 lines back) jumps!
    n_pool = len(pool)
    scores = [0.0] * n_pool
    predecessors: list[int | None] = [None] * n_pool

    line_groups: list[tuple[int, list[int]]] = []
    for idx, cand in enumerate(pool):
        if not line_groups or line_groups[-1][0] != cand.line_index:
            line_groups.append((cand.line_index, [idx]))
        else:
            line_groups[-1][1].append(idx)

    m_atoms = len(atoms)
    far_best_score = [float("-inf")] * (m_atoms + 1)
    far_best_idx: list[int | None] = [None] * (m_atoms + 1)
    far_pref_score = [float("-inf")] * (m_atoms + 1)
    far_pref_idx: list[int | None] = [None] * (m_atoms + 1)
    far_released_group = 0
    recent_window = 16

    for g_pos, (line_idx, group_indices) in enumerate(line_groups):
        # Release groups older than recent_window into the O(1) prefix-max table
        target_release = max(0, g_pos - recent_window)
        if target_release > far_released_group:
            while far_released_group < target_release:
                _, old_indices = line_groups[far_released_group]
                for p_idx in old_indices:
                    ea = pool[p_idx].end_atom
                    if scores[p_idx] > far_best_score[ea] + 1e-9:
                        far_best_score[ea] = scores[p_idx]
                        far_best_idx[ea] = p_idx
                far_released_group += 1
            run_s = float("-inf")
            run_i: int | None = None
            for a_i in range(m_atoms + 1):
                if far_best_score[a_i] > run_s + 1e-9:
                    run_s = far_best_score[a_i]
                    run_i = far_best_idx[a_i]
                far_pref_score[a_i] = run_s
                far_pref_idx[a_i] = run_i

        for idx in group_indices:
            cand = pool[idx]
            length_factor = min(1.18, 0.82 + 0.06 * min(cand.total_units, 6))
            node_reward = cand.confidence * length_factor + 0.22 + occurrence_bonus[idx]

            expected_prefix_units = lyric_unit_prefix[cand.line_index]
            excess_leading_atoms = max(0, cand.start_atom - expected_prefix_units - 6)
            best_score = node_reward - min(0.32, 0.005 * excess_leading_atoms)
            best_pred: int | None = None

            # Distant predecessor via O(1) prefix max (penalty capped at 0.46)
            far_idx = far_pref_idx[cand.start_atom]
            if far_idx is not None and pool[far_idx].start_ms < cand.start_ms:
                far_prev = pool[far_idx]
                skipped_lu = lyric_unit_prefix[cand.line_index] - lyric_unit_prefix[far_prev.line_index + 1]
                skipped_aa = cand.start_atom - far_prev.end_atom
                far_pen = min(0.46, 0.0075 * max(0, abs(skipped_aa - skipped_lu) - 3))
                far_cand_score = far_pref_score[cand.start_atom] + node_reward - far_pen
                if far_cand_score > best_score + 1e-9:
                    best_score = far_cand_score
                    best_pred = far_idx

            # Exact transition scoring over the last 16 active lyric lines
            for prev_g in range(far_released_group, g_pos):
                _, prev_indices = line_groups[prev_g]
                for prev_idx in prev_indices:
                    prev = pool[prev_idx]
                    if prev.end_atom > cand.start_atom or prev.start_ms >= cand.start_ms:
                        continue

                    skipped_lyric_units = lyric_unit_prefix[cand.line_index] - lyric_unit_prefix[prev.line_index + 1]
                    skipped_asr_atoms = cand.start_atom - prev.end_atom
                    mismatch_atoms = abs(skipped_asr_atoms - skipped_lyric_units)
                    skip_penalty = min(0.46, 0.0075 * max(0, mismatch_atoms - 3))

                    coherence_bonus = 0.0
                    line_gap = line_idx - prev.line_index
                    if line_gap == 1:
                        if skipped_asr_atoms <= 3 and (cand.start_ms - prev.end_ms) <= 6_500:
                            coherence_bonus = 0.16
                        elif skipped_asr_atoms <= 6:
                            coherence_bonus = 0.08
                    elif line_gap == 2 and mismatch_atoms <= 4:
                        coherence_bonus = 0.05

                    candidate_score = scores[prev_idx] + node_reward + coherence_bonus - skip_penalty
                    if candidate_score > best_score + 1e-9:
                        best_score = candidate_score
                        best_pred = prev_idx

            scores[idx] = best_score
            predecessors[idx] = best_pred

    # Apply trailing skipped-atoms penalty only as a tiny tie-breaker between competing terminal choruses
    total_atoms = len(atoms)
    total_lyric_units = lyric_unit_prefix[-1]
    final_scores: list[float] = []
    for idx, cand in enumerate(pool):
        remaining_lyric_units = total_lyric_units - lyric_unit_prefix[cand.line_index + 1]
        remaining_atoms = total_atoms - cand.end_atom
        excess_trailing = max(0, remaining_atoms - remaining_lyric_units - 6)
        final_scores.append(scores[idx] - min(0.30, 0.0045 * excess_trailing))

    best_end = max(range(n_pool), key=lambda i: round(final_scores[i], 7))
    selected: list[_LineCandidate] = []
    cursor: int | None = best_end
    while cursor is not None:
        selected.append(pool[cursor])
        cursor = predecessors[cursor]
    selected.reverse()

    return _filter_ambiguous_isolated_short_matches(selected, prepared_lines, candidates_by_line)


def _filter_ambiguous_isolated_short_matches(
    selected: list[_LineCandidate],
    prepared_lines: list[_PreparedLine],
    candidates_by_line: dict[int, list[_LineCandidate]],
) -> list[_LineCandidate]:
    """Reject genuinely unresolvable short-phrase ambiguities when zero disambiguating context exists."""
    if not selected:
        return []

    has_long_anchor = any(c.total_units >= 4 and c.combined_similarity >= 0.72 for c in selected)
    if has_long_anchor:
        return selected

    filtered: list[_LineCandidate] = []
    for cand in selected:
        pline = prepared_lines[cand.line_index]
        if pline.unit_count >= 4:
            filtered.append(cand)
            continue

        # Count identical short lines in the entire unanchored song vs distinct ASR peaks
        same_key_lines = [
            p.line_index
            for p in prepared_lines
            if p.canonical_key and p.canonical_key == pline.canonical_key
        ]
        line_peaks = [
            p for p in candidates_by_line.get(cand.line_index, [])
            if p.combined_similarity >= cand.combined_similarity - 0.08
        ]
        if len(same_key_lines) != len(line_peaks):
            # e.g. 2 identical short lines vs 1 ASR hit, or 1 short line vs 2 identical ASR hits with 0 context
            continue
        filtered.append(cand)
    return filtered


def _local_smith_waterman_candidate(
    pline: _PreparedLine,
    atoms: list[_StreamAtom],
    prob_prefix: list[float],
    atom_lower: int,
    atom_upper: int,
    time_lower_ms: int,
    time_upper_ms: int | None,
    *,
    min_word_probability: float,
) -> list[_LineCandidate]:
    """Recover partially-transcribed or low-clarity lines inside a bounded anchor gap."""
    units = pline.core_units
    k_len = len(units)
    g_len = atom_upper - atom_lower
    if not k_len or g_len <= 0:
        return []

    sub_atoms = atoms[atom_lower:atom_upper]

    # First try bounded full-line semi-global recall with relaxed local threshold
    relaxed_min = 0.85 if k_len == 1 else (0.64 if k_len == 2 else (0.54 if k_len == 3 else 0.46))
    semi_cands = _semi_global_recall_variant(
        pline.line_index,
        units,
        sub_atoms,
        _build_atom_prefix_probs(sub_atoms),
        min_combined_sim=relaxed_min,
        min_word_probability=min_word_probability,
    )
    valid_cands: list[_LineCandidate] = []
    for c in semi_cands:
        if k_len == 1 and c.surface_similarity < 0.99:
            continue
        if k_len == 2 and c.matched_units < 2:
            continue
        if k_len >= 3 and c.matched_units < 2:
            continue
        abs_start = atom_lower + c.start_atom
        abs_end = atom_lower + c.end_atom
        if c.start_ms < time_lower_ms:
            continue
        if time_upper_ms is not None and c.start_ms >= time_upper_ms:
            continue
        valid_cands.append(
            _LineCandidate(
                line_index=pline.line_index,
                start_atom=abs_start,
                end_atom=abs_end,
                start_ms=c.start_ms,
                end_ms=min(c.end_ms, time_upper_ms) if time_upper_ms is not None else c.end_ms,
                combined_similarity=c.combined_similarity,
                surface_similarity=c.surface_similarity,
                word_probability=c.word_probability,
                matched_units=c.matched_units,
                total_units=k_len,
                tier="local",
            )
        )

    if valid_cands or k_len < 4:
        return valid_cands

    # Second: Local Smith-Waterman sub-phrase recovery for long lines where ASR swallowed half the line
    # H[i][j] tracks (score, u_start, a_start, matched_units, surf_sum)
    gap_penalty = 0.62
    prev_score = [0.0] * (g_len + 1)
    prev_ustart = [0] * (g_len + 1)
    prev_astart = list(range(g_len + 1))
    prev_matched = [0] * (g_len + 1)
    prev_surf = [0.0] * (g_len + 1)

    best_islands: list[tuple[float, int, int, int, int, int, float]] = []
    for i in range(1, k_len + 1):
        u = units[i - 1]
        curr_score = [0.0] * (g_len + 1)
        curr_ustart = [i] * (g_len + 1)
        curr_astart = list(range(g_len + 1))
        curr_matched = [0] * (g_len + 1)
        curr_surf = [0.0] * (g_len + 1)

        for j in range(1, g_len + 1):
            a = sub_atoms[j - 1]
            broken = j >= 2 and (sub_atoms[j - 1].start_ms - sub_atoms[j - 2].end_ms > MAX_INTRA_LINE_GAP_MS)
            comb_sim, surf_sim = unit_similarity(u, a.unit)
            gain = (comb_sim - 0.35) * u.weight if comb_sim >= 0.70 else -0.70 * u.weight

            s_best = 0.0
            u_orig = i - 1
            a_orig = j - 1
            m_cnt = 0
            sf_sum = 0.0

            # Diagonal match/sub
            if prev_score[j - 1] > 0.0 and not broken:
                cand_s = prev_score[j - 1] + gain
                if cand_s > s_best:
                    s_best = cand_s
                    u_orig = prev_ustart[j - 1]
                    a_orig = prev_astart[j - 1]
                    m_cnt = prev_matched[j - 1] + (1 if comb_sim >= 0.70 else 0)
                    sf_sum = prev_surf[j - 1] + surf_sim
            elif gain > 0.0:
                s_best = gain
                u_orig = i - 1
                a_orig = j - 1
                m_cnt = 1
                sf_sum = surf_sim

            # Lyric deletion
            if prev_score[j] - gap_penalty * u.weight > s_best:
                s_best = prev_score[j] - gap_penalty * u.weight
                u_orig = prev_ustart[j]
                a_orig = prev_astart[j]
                m_cnt = prev_matched[j]
                sf_sum = prev_surf[j]

            # Atom insertion
            if not broken and curr_score[j - 1] - gap_penalty * a.unit.weight > s_best:
                s_best = curr_score[j - 1] - gap_penalty * a.unit.weight
                u_orig = curr_ustart[j - 1]
                a_orig = curr_astart[j - 1]
                m_cnt = curr_matched[j - 1]
                sf_sum = curr_surf[j - 1]

            curr_score[j] = s_best
            curr_ustart[j] = u_orig
            curr_astart[j] = a_orig
            curr_matched[j] = m_cnt
            curr_surf[j] = sf_sum

            if m_cnt >= 3 and s_best >= 1.15:
                best_islands.append((s_best, u_orig, i, a_orig, j, m_cnt, sf_sum))

        prev_score, prev_ustart, prev_astart, prev_matched, prev_surf = (
            curr_score, curr_ustart, curr_astart, curr_matched, curr_surf
        )

    if not best_islands:
        return []

    best_islands.sort(key=lambda item: (item[0], item[5], item[6]), reverse=True)
    results: list[_LineCandidate] = []
    for score, u_start, u_end, a_start, a_end, m_cnt, sf_sum in best_islands[:8]:
        span_atoms = a_end - a_start
        u_span = max(1, u_end - u_start)
        local_precision = m_cnt / max(u_span, span_atoms)
        coverage = m_cnt / k_len
        if local_precision < 0.72 or coverage < 0.32:
            continue
        abs_start = atom_lower + a_start
        abs_end = atom_lower + a_end
        word_prob = (prob_prefix[abs_end] - prob_prefix[abs_start]) / max(1, span_atoms)
        if word_prob < min_word_probability:
            continue

        hit_start_ms = sub_atoms[a_start].start_ms
        hit_end_ms = max(hit_start_ms + MIN_SEGMENT_DURATION_MS, sub_atoms[a_end - 1].end_ms)
        if hit_start_ms < time_lower_ms or (time_upper_ms is not None and hit_start_ms >= time_upper_ms):
            continue

        # Project leading/trailing missing syllables conservatively inside immediate silence margin
        pace_ms = max(140, min(420, round((hit_end_ms - hit_start_ms) / max(1, u_span))))
        left_limit = max(time_lower_ms, sub_atoms[a_start - 1].end_ms if a_start > 0 else time_lower_ms)
        right_limit = min(
            time_upper_ms if time_upper_ms is not None else hit_end_ms + 4_000,
            sub_atoms[a_end].start_ms if a_end < g_len else (time_upper_ms if time_upper_ms is not None else hit_end_ms + 4_000),
        )
        proj_start = max(left_limit, hit_start_ms - u_start * pace_ms)
        proj_end = min(max(proj_start + MIN_SEGMENT_DURATION_MS, right_limit), hit_end_ms + (k_len - u_end) * pace_ms)
        eff_sim = min(0.84, 0.45 * local_precision + 0.55 * coverage + 0.08)

        results.append(
            _LineCandidate(
                line_index=pline.line_index,
                start_atom=abs_start,
                end_atom=abs_end,
                start_ms=proj_start,
                end_ms=max(proj_start + MIN_SEGMENT_DURATION_MS, proj_end),
                combined_similarity=eff_sim,
                surface_similarity=min(1.0, sf_sum / k_len),
                word_probability=word_prob,
                matched_units=m_cnt,
                total_units=k_len,
                tier="local",
            )
        )

    return _nms_distinct_occurrences(results, atoms, max_peaks=4)


def _secondary_local_backfill(
    prepared_lines: list[_PreparedLine],
    primary: list[_LineCandidate],
    atoms: list[_StreamAtom],
    prob_prefix: list[float],
    *,
    min_word_probability: float,
) -> list[_LineCandidate]:
    """Run local bounded DP inside each gap between primary anchors."""
    if not primary:
        return []

    boundaries: list[tuple[int, int, int, int, int, int | None]] = []
    first = primary[0]
    if first.line_index > 0 and first.start_atom > 0:
        boundaries.append((0, first.line_index, 0, first.start_atom, 0, first.start_ms))

    for left, right in zip(primary, primary[1:]):
        if right.line_index - left.line_index > 1 and right.start_atom > left.end_atom:
            boundaries.append(
                (left.line_index + 1, right.line_index, left.end_atom, right.start_atom, left.end_ms, right.start_ms)
            )

    last = primary[-1]
    if last.line_index + 1 < len(prepared_lines) and last.end_atom < len(atoms):
        boundaries.append((last.line_index + 1, len(prepared_lines), last.end_atom, len(atoms), last.end_ms, None))

    recovered: list[_LineCandidate] = []
    for l_start, l_end, a_start, a_end, t_min, t_max in boundaries:
        gap_lines = [prepared_lines[i] for i in range(l_start, l_end) if prepared_lines[i].core_units]
        if not gap_lines:
            continue

        gap_pool: list[_LineCandidate] = []
        cands_per_line: dict[int, list[_LineCandidate]] = {}
        for pline in gap_lines:
            cands = _local_smith_waterman_candidate(
                pline,
                atoms,
                prob_prefix,
                a_start,
                a_end,
                t_min,
                t_max,
                min_word_probability=min_word_probability,
            )
            if cands:
                cands_per_line[pline.line_index] = cands

        # Reject ambiguous duplicate short lines within the same local gap when counts disagree
        for pline in gap_lines:
            cands = cands_per_line.get(pline.line_index)
            if not cands:
                continue
            if pline.unit_count < 4:
                same_in_gap = [p for p in gap_lines if p.canonical_key == pline.canonical_key]
                if len(same_in_gap) > 1 and len(cands) == 1 and all(
                    len(cands_per_line.get(p.line_index, [])) == 1
                    and cands_per_line[p.line_index][0].start_atom == cands[0].start_atom
                    for p in same_in_gap
                ):
                    continue
                if len(same_in_gap) == 1 and len(cands) > 1 and (t_min == 0 or t_max is None):
                    # Open-ended prefix/suffix gap with multiple identical short phrase hits remains ambiguous
                    continue
            gap_pool.extend(cands)

        if not gap_pool:
            continue

        gap_pool.sort(key=lambda c: (c.line_index, c.start_atom, c.end_atom))
        g_scores = [0.0] * len(gap_pool)
        g_preds: list[int | None] = [None] * len(gap_pool)
        for idx, cand in enumerate(gap_pool):
            best_s = cand.confidence + 0.15
            best_p: int | None = None
            for prev_idx in range(idx):
                prev = gap_pool[prev_idx]
                if (
                    prev.line_index >= cand.line_index
                    or prev.end_atom > cand.start_atom
                    or prev.start_ms >= cand.start_ms
                ):
                    continue
                s = g_scores[prev_idx] + cand.confidence + 0.18
                if s > best_s + 1e-9:
                    best_s = s
                    best_p = prev_idx
            g_scores[idx] = best_s
            g_preds[idx] = best_p

        cursor: int | None = max(range(len(gap_pool)), key=lambda i: round(g_scores[i], 7))
        chosen: list[_LineCandidate] = []
        while cursor is not None:
            chosen.append(gap_pool[cursor])
            cursor = g_preds[cursor]
        recovered.extend(reversed(chosen))

    return sorted(primary + recovered, key=lambda c: c.line_index)


def sanitize_monotonic_alignments(
    lines: list[dict],
    alignments: list[dict],
    duration_ms: int | None = None,
) -> list[dict]:
    """Guarantee strict lyric order, non-overlapping monotonic timestamps, and duration bounds."""
    if not alignments:
        return []

    line_order = {str(line.get("id", idx)): idx for idx, line in enumerate(lines)}
    max_ms = int(duration_ms) if duration_ms is not None and duration_ms > 0 else None

    ordered = sorted(
        alignments,
        key=lambda item: int(item.get("lineIndex", line_order.get(str(item["id"]), len(lines)))),
    )

    cleaned: list[dict] = []
    for item in ordered:
        line_id = str(item["id"])
        line_idx = int(item.get("lineIndex", line_order.get(line_id, -1)))
        start_ms = max(0, int(round(item["startMs"])))
        end_ms = max(start_ms + 1, int(round(item["endMs"])))
        if max_ms is not None:
            if start_ms >= max_ms:
                continue
            end_ms = min(max_ms, end_ms)
            if end_ms <= start_ms:
                continue

        if cleaned:
            prev = cleaned[-1]
            if start_ms < prev["startMs"]:
                # Never allow backward timestamps; keep higher-confidence neighbor
                if float(item.get("confidence", 0.0)) > float(prev.get("confidence", 0.0)) + 0.15:
                    cleaned.pop()
                else:
                    continue
            elif start_ms == prev["startMs"]:
                # Nudge by 1..60ms if previous has room, otherwise keep higher-confidence item
                if prev["endMs"] - prev["startMs"] >= 40:
                    mid = prev["startMs"] + max(1, min(60, (prev["endMs"] - prev["startMs"]) // 2))
                    prev["endMs"] = mid
                    start_ms = mid
                    end_ms = max(start_ms + 1, end_ms)
                    if max_ms is not None and end_ms > max_ms:
                        continue
                else:
                    continue

        if cleaned and cleaned[-1]["endMs"] > start_ms:
            cleaned[-1]["endMs"] = start_ms
            if cleaned[-1]["endMs"] <= cleaned[-1]["startMs"]:
                cleaned.pop()

        entry: dict[str, object] = {
            "id": line_id,
            "startMs": start_ms,
            "endMs": end_ms,
            "confidence": round(max(0.0, min(1.0, float(item.get("confidence", 0.0)))), 4),
        }
        if "lineIndex" in item or line_idx >= 0:
            entry["lineIndex"] = line_idx
        cleaned.append(entry)

    return cleaned


def find_trusted_anchors(
    lines: list[dict],
    words: list[TimedWord],
    *,
    min_similarity: float = 0.82,
    min_word_probability: float = 0.35,
    duration_ms: int | None = None,
) -> list[dict]:
    """Find globally monotonic, context-disambiguated lyric anchors with dual-layer phonetic-lexical scoring."""
    if not lines or not words:
        return []

    language_hint = detect_dominant_script([str(line.get("text", "")) for line in lines])
    prepared_lines = _prepare_lines(lines, language_hint)
    if not any(p.core_units for p in prepared_lines):
        return []

    atoms = _build_stream_atoms(words, language_hint)
    if not atoms:
        return []

    prob_prefix = _build_atom_prefix_probs(atoms)
    candidates_by_line = _recall_primary_candidates(
        prepared_lines,
        atoms,
        prob_prefix,
        min_similarity=min_similarity,
        min_word_probability=min_word_probability,
    )
    skeleton = _select_global_monotonic_skeleton(prepared_lines, candidates_by_line, atoms)
    selected = _secondary_local_backfill(
        prepared_lines,
        skeleton,
        atoms,
        prob_prefix,
        min_word_probability=min_word_probability,
    )
    if not selected:
        return []

    raw_results = [
        {
            "id": prepared_lines[cand.line_index].line_id,
            "lineIndex": cand.line_index,
            "startMs": cand.start_ms,
            "endMs": cand.end_ms,
            "confidence": round(cand.confidence, 4),
        }
        for cand in selected
    ]
    return sanitize_monotonic_alignments(lines, raw_results, duration_ms=duration_ms)


def backfill_unmatched_intervals(
    lines: list[dict],
    matched: list[dict],
    words: list[TimedWord],
    *,
    duration_ms: int | None = None,
    max_gap_lines: int = 3,
) -> list[dict]:
    """Conservatively backfill 1..3 missing vocal lines inside tight or vocal-evidenced interior gaps."""
    if not lines or len(matched) < 2:
        return sanitize_monotonic_alignments(lines, matched, duration_ms=duration_ms)

    language_hint = detect_dominant_script([str(line.get("text", "")) for line in lines])
    prepared = _prepare_lines(lines, language_hint)
    line_order = {str(line.get("id", idx)): idx for idx, line in enumerate(lines)}
    ordered = sorted(
        matched,
        key=lambda item: int(item.get("lineIndex", line_order.get(str(item["id"]), len(lines)))),
    )

    interpolated: list[dict] = list(ordered)
    for left, right in zip(ordered, ordered[1:]):
        left_idx = int(left.get("lineIndex", line_order.get(str(left["id"]), -1)))
        right_idx = int(right.get("lineIndex", line_order.get(str(right["id"]), -1)))
        if right_idx - left_idx <= 1:
            continue
        if float(left.get("confidence", 0.0)) < 0.42 or float(right.get("confidence", 0.0)) < 0.42:
            continue

        missing_lines = [prepared[i] for i in range(left_idx + 1, right_idx) if prepared[i].core_units]
        if not missing_lines or len(missing_lines) > max_gap_lines:
            continue

        gap_start = int(left["endMs"])
        gap_end = int(right["startMs"])
        gap_duration = gap_end - gap_start
        total_units = max(1, sum(max(1, p.unit_count) for p in missing_lines))
        min_needed_ms = max(220 * len(missing_lines), 85 * total_units)
        if gap_duration < min_needed_ms:
            continue

        # Check for actual residual ASR vocal activity inside the gap
        gap_words = [
            w for w in words
            if w.probability >= 0.15
            and round(w.start * 1000) >= gap_start - 80
            and round(w.end * 1000) <= gap_end + 80
            and any(ch.isalnum() for ch in w.text)
        ]

        alloc_start = gap_start
        alloc_end = gap_end
        if gap_words:
            # Anchor onto detected vocal activity span, trimming leading/trailing instrumental silence!
            clusters: list[list[TimedWord]] = [[gap_words[0]]]
            for gw in gap_words[1:]:
                if (gw.start - clusters[-1][-1].end) > 6.0:
                    clusters.append([gw])
                else:
                    clusters[-1].append(gw)
            if len(clusters) == 1:
                chosen_words = clusters[0]
            else:
                full_v_span = round(clusters[-1][-1].end * 1000) - round(clusters[0][0].start * 1000)
                if full_v_span <= 8_500 * len(missing_lines):
                    chosen_words = [w for cl in clusters for w in cl]
                else:
                    chosen_words = max(clusters, key=lambda cl: sum(max(0.05, x.end - x.start) for x in cl))

            v_start = max(gap_start, round(chosen_words[0].start * 1000))
            v_end = min(gap_end, round(chosen_words[-1].end * 1000))
            mean_prob = sum(w.probability for w in chosen_words) / len(chosen_words)
            leading_silence = v_start - gap_start
            trailing_silence = gap_end - v_end

            # Reject if gap_words is a clear, high-confidence unscripted section isolated by long silences
            # (e.g. an ad-lib bridge when the pasted lyrics had an unsung verse cut from the audio!)
            if mean_prob >= 0.70 and (leading_silence > 3_200 or trailing_silence > 3_200):
                joined_asr = " ".join(w.text for w in chosen_words)
                joined_missing = " ".join(p.prepared.core for p in missing_lines)
                if similarity(joined_missing, joined_asr) < 0.28:
                    continue

            if v_end - v_start >= min_needed_ms and (v_end - v_start) <= 8_500 * len(missing_lines):
                alloc_start, alloc_end = v_start, v_end
            else:
                continue
        else:
            # Zero ASR tokens in gap: only interpolate tight continuous couplet gaps (never across interludes)
            if (
                len(missing_lines) > 2
                or gap_duration > min(5_200 * len(missing_lines), 1_050 * total_units)
            ):
                continue
            pad = min(80, max(0, (gap_duration - min_needed_ms) // 3))
            alloc_start = gap_start + pad
            alloc_end = gap_end - pad

        span_ms = alloc_end - alloc_start
        if span_ms < 120 * len(missing_lines):
            continue

        breath_ms = min(80, max(0, (span_ms - 120 * len(missing_lines)) // max(1, len(missing_lines))))
        usable_ms = span_ms - breath_ms * (len(missing_lines) - 1)
        cursor_ms = alloc_start
        neighbor_conf = min(float(left.get("confidence", 0.6)), float(right.get("confidence", 0.6)))
        interp_conf = round(min(0.58, max(0.38, neighbor_conf * (0.68 if gap_words else 0.58))), 4)

        for idx, pline in enumerate(missing_lines):
            share = round(usable_ms * max(1, pline.unit_count) / total_units)
            l_start = cursor_ms
            l_end = alloc_end if idx + 1 == len(missing_lines) else min(alloc_end, l_start + max(120, share))
            if l_end <= l_start:
                break
            interpolated.append(
                {
                    "id": pline.line_id,
                    "lineIndex": pline.line_index,
                    "startMs": l_start,
                    "endMs": l_end,
                    "confidence": interp_conf,
                }
            )
            cursor_ms = min(alloc_end, l_end + breath_ms)

    return sanitize_monotonic_alignments(lines, interpolated, duration_ms=duration_ms)


def align_lyrics_with_words(
    lines: list[dict],
    words: list[TimedWord],
    *,
    min_similarity: float = 0.82,
    min_word_probability: float = 0.35,
    duration_ms: int | None = None,
    allow_interpolation: bool = True,
) -> list[dict]:
    """Full ASR-to-lyrics alignment pipeline: anchors + local phonetic recovery + bounded gap backfill."""
    anchors = find_trusted_anchors(
        lines,
        words,
        min_similarity=min_similarity,
        min_word_probability=min_word_probability,
        duration_ms=duration_ms,
    )
    if not allow_interpolation or len(anchors) < 2:
        return anchors
    return backfill_unmatched_intervals(
        lines,
        anchors,
        words,
        duration_ms=duration_ms,
    )

'use strict';

/**
 * Safe Regex Compilation (ReDoS Prevention)
 * ──────────────────────────────────────────
 * Performs a structural single-pass scan over regex patterns (e.g. college
 * roll-number formats) to reject nested quantifiers, brace quantifiers inside
 * repeated groups, alternations under variable repetition, backreferences, and
 * lookarounds before compiling with `new RegExp`.
 */

const MAX_PATTERN_LENGTH = 200;

/**
 * Read a quantifier starting at `idx`.
 * Returns `{ nextIdx, isVariable, isExact }` or `null` if no quantifier starts here.
 */
const readQuantifier = (pattern, idx) => {
    const ch = pattern[idx];
    if (ch === '*' || ch === '+') {
        const nextIdx = pattern[idx + 1] === '?' ? idx + 2 : idx + 1;
        return { nextIdx, isVariable: true, isExact: false };
    }
    if (ch === '?') {
        const nextIdx = pattern[idx + 1] === '?' ? idx + 2 : idx + 1;
        return { nextIdx, isVariable: false, isExact: false };
    }
    if (ch === '{') {
        const slice = pattern.slice(idx);
        const match = slice.match(/^\{(\d+)(?:,(\d*))?\}(\??)/);
        if (!match) return null;
        const min = Number(match[1]);
        const hasComma = match[0].includes(',');
        const maxStr = match[2];
        const isExact = !hasComma || (maxStr !== '' && Number(maxStr) === min);
        return {
            nextIdx: idx + match[0].length,
            isVariable: !isExact,
            isExact,
        };
    }
    return null;
};

/**
 * Structural check against catastrophic backtracking constructs:
 *  - No numeric or named backreferences (`\1`, `\k<...>`)
 *  - No lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`)
 *  - No stacked quantifiers on the same atom (`a++`, `a+*`, `a{1,3}+`)
 *  - No variable quantifier wrapping a group that contains any quantifier (`(a+)+`, `((a+))+`, `(a{1,100})+`)
 *  - No repetition quantifier wrapping an alternation group (`(a|aa)+`, `(a|a)*`)
 */
const isStructurallySafeRegex = (pattern) => {
    // Stack of open groups: `{ hasInnerQuantifier, hasAlternation }`
    const groupStack = [];
    let i = 0;
    let lastAtomKind = 'none'; // 'none' | 'anchor' | 'atom' | 'group'
    let closedGroupMeta = null;

    while (i < pattern.length) {
        const ch = pattern[i];

        // Escaped sequence
        if (ch === '\\') {
            if (i + 1 >= pattern.length) return false;
            const next = pattern[i + 1];
            // Block numeric/named backreferences which make matching super-polynomial
            if ((next >= '0' && next <= '9') || next === 'k') return false;
            i += 2;
            lastAtomKind = 'atom';
            closedGroupMeta = null;
            continue;
        }

        // Character class [...]
        if (ch === '[') {
            i += 1;
            if (pattern[i] === '^') i += 1;
            if (pattern[i] === ']') i += 1;
            let closed = false;
            while (i < pattern.length) {
                if (pattern[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (pattern[i] === ']') {
                    closed = true;
                    i += 1;
                    break;
                }
                i += 1;
            }
            if (!closed) return false;
            lastAtomKind = 'atom';
            closedGroupMeta = null;
            continue;
        }

        // Group open
        if (ch === '(') {
            let nextIdx = i + 1;
            if (pattern[nextIdx] === '?') {
                const sub = pattern.slice(nextIdx + 1);
                // Block lookaheads / lookbehinds; advance past non-capturing (?:...) or named (?<name>...)
                if (
                    sub.startsWith('=') ||
                    sub.startsWith('!') ||
                    sub.startsWith('<=') ||
                    sub.startsWith('<!')
                ) {
                    return false;
                }
                if (sub.startsWith(':')) {
                    nextIdx += 2;
                } else if (sub.startsWith('<')) {
                    const gtIdx = pattern.indexOf('>', nextIdx + 2);
                    if (gtIdx === -1) return false;
                    nextIdx = gtIdx + 1;
                } else {
                    return false;
                }
            }
            groupStack.push({ hasInnerQuantifier: false, hasAlternation: false });
            i = nextIdx;
            lastAtomKind = 'none';
            closedGroupMeta = null;
            continue;
        }

        // Group close
        if (ch === ')') {
            if (groupStack.length === 0) return false;
            closedGroupMeta = groupStack.pop();
            i += 1;
            lastAtomKind = 'group';
            continue;
        }

        // Alternation
        if (ch === '|') {
            if (groupStack.length > 0) {
                groupStack[groupStack.length - 1].hasAlternation = true;
            }
            i += 1;
            lastAtomKind = 'none';
            closedGroupMeta = null;
            continue;
        }

        // Anchors
        if (ch === '^' || ch === '$') {
            i += 1;
            lastAtomKind = 'anchor';
            closedGroupMeta = null;
            continue;
        }

        // Quantifier check
        const q = readQuantifier(pattern, i);
        if (q) {
            if (lastAtomKind === 'none' || lastAtomKind === 'anchor' || lastAtomKind === 'quantified') {
                // Reject stacked or dangling quantifiers (e.g. a++, ^+, a{1,3}*)
                return false;
            }

            if (lastAtomKind === 'group' && closedGroupMeta) {
                if (q.isVariable && (closedGroupMeta.hasInnerQuantifier || closedGroupMeta.hasAlternation)) {
                    return false;
                }
            }

            // Propagate variable quantifiers or repeating outer quantifiers up to enclosing groups
            if (!q.isExact && groupStack.length > 0) {
                for (const frame of groupStack) {
                    frame.hasInnerQuantifier = true;
                }
            } else if (lastAtomKind === 'group' && closedGroupMeta?.hasInnerQuantifier && groupStack.length > 0) {
                for (const frame of groupStack) {
                    frame.hasInnerQuantifier = true;
                }
            }

            i = q.nextIdx;
            // Disallow immediately trailing modifier unless already consumed `?`
            if (readQuantifier(pattern, i)) return false;
            lastAtomKind = 'quantified';
            closedGroupMeta = null;
            continue;
        }

        // Literal / wildcard `.`
        i += 1;
        lastAtomKind = 'atom';
        closedGroupMeta = null;
    }

    return groupStack.length === 0;
};

/**
 * Checks whether a regex pattern string is syntactically valid and free of
 * catastrophic backtracking constructs.
 *
 * @param {string} patternStr
 * @returns {RegExp|null} Compiled RegExp if safe, otherwise null.
 */
const compileSafePattern = (patternStr) => {
    if (typeof patternStr !== 'string') return null;
    const trimmed = patternStr.trim();
    if (!trimmed || trimmed.length > MAX_PATTERN_LENGTH) return null;

    if (!isStructurallySafeRegex(trimmed)) return null;

    try {
        return new RegExp(trimmed);
    } catch {
        return null;
    }
};

module.exports = { compileSafePattern, MAX_PATTERN_LENGTH };

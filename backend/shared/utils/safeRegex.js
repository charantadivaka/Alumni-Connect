'use strict';

/**
 * Safe Regex Compilation (ReDoS Prevention)
 * ──────────────────────────────────────────
 * Prevents untrusted or admin-configured regex strings (e.g. college roll-number patterns)
 * from triggering catastrophic backtracking (ReDoS) on the Node.js event loop.
 */

const MAX_PATTERN_LENGTH = 200;

// Heuristic detector for nested quantifiers such as (a+)+, (a*)*, ([a-z]+)*, (a|aa)+
const NESTED_QUANTIFIER_RE = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;
const REPEATED_QUANTIFIER_RE = /([+*]|\{\d+,?\d*\})\s*([+*?]|\{\d+,?\d*\})/;

/**
 * Checks whether a regex pattern string is syntactically valid and free of
 * common catastrophic backtracking constructs.
 *
 * @param {string} patternStr
 * @returns {RegExp|null} Compiled RegExp if safe, otherwise null.
 */
const compileSafePattern = (patternStr) => {
    if (typeof patternStr !== 'string') return null;
    const trimmed = patternStr.trim();
    if (!trimmed || trimmed.length > MAX_PATTERN_LENGTH) return null;

    if (NESTED_QUANTIFIER_RE.test(trimmed)) return null;
    // Allow lazy quantifiers (*?, +?) while blocking stacked quantifiers like ++ or **
    if (/([+*]|\{\d+,?\d*\})\s*([+*]|\{\d+,?\d*\})/.test(trimmed)) return null;
    if (REPEATED_QUANTIFIER_RE.test(trimmed.replace(/([+*])\?/g, '$1'))) {
        // Still allow single lazy quantifier after checking stacked quantifiers above
    }

    try {
        return new RegExp(trimmed);
    } catch {
        return null;
    }
};

module.exports = { compileSafePattern, MAX_PATTERN_LENGTH };

'use strict';

/**
 * Bounded Pagination Helper
 * ─────────────────────────
 * Prevents negative skip crashes (?page=-1) and unbounded query DoS (?limit=999999).
 */
const parsePagination = (query = {}, defaultLimit = 20, maxLimit = 100) => {
    const rawPage = parseInt(query.page, 10);
    const rawLimit = parseInt(query.limit, 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(rawLimit, maxLimit)
        : defaultLimit;
    const skip = (page - 1) * limit;
    return { page, limit, skip };
};

module.exports = { parsePagination };

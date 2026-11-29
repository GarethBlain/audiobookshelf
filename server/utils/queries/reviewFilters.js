const Sequelize = require('sequelize')

/**
 * Sorting and filtering lists of books, podcasts, series and authors by rating.
 *
 * There are three ratings to sort or filter by, each on its own: the user's private rating, the user's public rating
 * and the average of the other users' public ratings. Each is a sub-query on the reviews table, so the list queries need
 * no extra join. A query that uses one needs a `userId` replacement.
 */

const RATING_KEYS = ['privateRating', 'publicRating', 'averageRating']

/**
 * @param {string} key one of RATING_KEYS
 * @param {import('../../models/Review').ReviewEntityType} entityType
 * @param {string} [tableName] what the query calls the table of the rated rows, where that is not the entity type
 * @returns {string} sub-query for that rating of the row, null when it has none
 */
function getRatingQuery(key, entityType, tableName = entityType) {
  const reviewsOfRow = `r.entityType = '${entityType}' AND r.entityId = \`${tableName}\`.\`id\``
  if (key === 'averageRating') {
    // The user's own rating is left out, it has a rating of its own. Rounded the same as the average that is shown.
    return `(SELECT ROUND(AVG(r.publicRating), 1) FROM reviews r WHERE r.userId != :userId AND ${reviewsOfRow})`
  }
  return `(SELECT r.${key} FROM reviews r WHERE r.userId = :userId AND ${reviewsOfRow})`
}

module.exports = {
  ratingKeys: RATING_KEYS,

  /**
   * Whether a sort key or filter group is one of the ratings
   *
   * @param {string} key
   * @returns {boolean}
   */
  isRatingKey(key) {
    return RATING_KEYS.includes(key) && !!global.ServerSettings.reviewsEnabled
  },

  /**
   * Order for sorting by a rating. Rows without that rating come last in both directions.
   *
   * @param {string} sortBy one of RATING_KEYS
   * @param {boolean} sortDesc
   * @param {import('../../models/Review').ReviewEntityType} entityType
   * @returns {[import('sequelize').Utils.Literal]}
   */
  getOrder(sortBy, sortDesc, entityType) {
    return [Sequelize.literal(`${getRatingQuery(sortBy, entityType)} ${sortDesc ? 'DESC' : 'ASC'} NULLS LAST`)]
  },

  /**
   * Where options for filtering by a rating.
   *
   * @param {string} group one of RATING_KEYS
   * @param {string} value 1 to 5 for that many stars exactly, with "+" for that many and up or "-" for that many and under,
   *   "none" for rows without that rating, or "finished-none" for books the user finished without giving that rating
   * @param {import('../../models/Review').ReviewEntityType} entityType
   * @param {string} [tableName] what the query calls the table of the rated rows, where that is not the entity type
   * @returns {Sequelize.WhereOptions}
   */
  getWhere(group, value, entityType, tableName = entityType) {
    const rating = Sequelize.literal(getRatingQuery(group, entityType, tableName))

    if (value === 'none') {
      return Sequelize.where(rating, null)
    }
    if (value === 'finished-none' && entityType === 'book' && group !== 'averageRating') {
      return [Sequelize.where(rating, null), Sequelize.literal(`EXISTS (SELECT 1 FROM mediaProgresses mp WHERE mp.userId = :userId AND mp.mediaItemId = \`${tableName}\`.\`id\` AND mp.isFinished = 1)`)]
    }

    const [, stars, range] = /^([1-5])([+-]?)$/.exec(value) || []
    if (!stars) return {}

    // Rows without the rating match none of these, so "and under" does not include them
    const operator = range === '+' ? Sequelize.Op.gte : range === '-' ? Sequelize.Op.lte : Sequelize.Op.eq
    return Sequelize.where(rating, { [operator]: Number(stars) })
  }
}

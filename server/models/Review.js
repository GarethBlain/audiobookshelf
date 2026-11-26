const { DataTypes, Model, Op } = require('sequelize')

/**
 * A user's rating and review of a book, author or series.
 *
 * Each review has two optional parts:
 * - public: rating + review text, visible to other users who can access the entity
 * - private: rating + notes, only ever visible to the review's owner
 *
 * Reviews keep a snapshot of what they rate (title, author name, ISBN, ASIN) and
 * deliberately have no foreign key to the entity. Removing a book, author or series
 * from a library therefore keeps the review, and it is relinked automatically if a
 * matching entity is added again (see relinkOrphans).
 *
 * @typedef {'book'|'author'|'series'} ReviewEntityType
 *
 * @typedef ReviewSnapshot
 * @property {string} title Book title, author name or series name
 * @property {string|null} authorName Book author names (books only)
 * @property {string|null} isbn
 * @property {string|null} asin
 */

const ENTITY_TYPES = ['book', 'author', 'series']
const MAX_TEXT_LENGTH = 10000

class Review extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {UUIDV4} */
    this.userId
    /** @type {ReviewEntityType} */
    this.entityType
    /** @type {UUIDV4} */
    this.entityId
    /** @type {string} */
    this.title
    /** @type {string} */
    this.authorName
    /** @type {string} */
    this.isbn
    /** @type {string} */
    this.asin
    /** @type {number} */
    this.publicRating
    /** @type {string} */
    this.publicReview
    /** @type {number} */
    this.privateRating
    /** @type {string} */
    this.privateNotes
    /** @type {Date} */
    this.createdAt
    /** @type {Date} */
    this.updatedAt

    // Expanded properties

    /** @type {import('./User')} */
    this.user
  }

  static get entityTypes() {
    return ENTITY_TYPES
  }

  static get maxTextLength() {
    return MAX_TEXT_LENGTH
  }

  /**
   * Snapshot of the entity being reviewed, so the review still makes sense after the entity is removed
   *
   * @param {ReviewEntityType} entityType
   * @param {import('./Book')|import('./Author')|import('./Series')} entity Books must have authors loaded
   * @returns {ReviewSnapshot}
   */
  static getSnapshot(entityType, entity) {
    if (entityType === 'book') {
      const book = /** @type {import('./Book')} */ (entity)
      return {
        title: book.title,
        authorName: book.authors?.length ? book.authorName : null,
        isbn: book.isbn || null,
        asin: book.asin || null
      }
    }
    if (entityType === 'author') {
      const author = /** @type {import('./Author')} */ (entity)
      return { title: author.name, authorName: null, isbn: null, asin: author.asin || null }
    }
    const series = /** @type {import('./Series')} */ (entity)
    return { title: series.name, authorName: null, isbn: null, asin: null }
  }

  /**
   * Relink reviews whose entity was removed to a matching entity that now exists.
   * Books match on ASIN, ISBN or title + author, authors on ASIN or name, series on name.
   * A review is only relinked if its user has no review of the new entity already.
   *
   * @param {ReviewEntityType} entityType
   * @param {string} entityId
   * @param {ReviewSnapshot} snapshot Snapshot of the existing entity
   * @returns {Promise<number>} number of reviews relinked
   */
  static async relinkOrphans(entityType, entityId, snapshot) {
    const matchers = [{ title: snapshot.title }]
    if (snapshot.asin) matchers.push({ asin: snapshot.asin })
    if (snapshot.isbn) matchers.push({ isbn: snapshot.isbn })

    const candidates = await this.findAll({
      where: {
        entityType,
        entityId: { [Op.ne]: entityId },
        [Op.or]: matchers
      }
    })
    if (!candidates.length) return 0

    const normalize = (str) => (str || '').trim().toLowerCase()
    const matching = candidates.filter((review) => {
      if (snapshot.asin && review.asin === snapshot.asin) return true
      if (snapshot.isbn && review.isbn === snapshot.isbn) return true
      if (normalize(review.title) !== normalize(snapshot.title)) return false
      // Books with the same title only match if the authors match too
      return entityType !== 'book' || normalize(review.authorName) === normalize(snapshot.authorName)
    })
    if (!matching.length) return 0

    // Only relink reviews whose entity no longer exists
    const entityModel = this.sequelize.models[entityType]
    const existing = await entityModel.findAll({
      where: { id: matching.map((r) => r.entityId) },
      attributes: ['id']
    })
    const existingIds = new Set(existing.map((e) => e.id))

    const alreadyReviewed = await this.findAll({
      where: { entityType, entityId },
      attributes: ['userId']
    })
    const usersWithReview = new Set(alreadyReviewed.map((r) => r.userId))

    let relinked = 0
    for (const review of matching) {
      if (existingIds.has(review.entityId) || usersWithReview.has(review.userId)) continue
      await review.update({ entityId })
      usersWithReview.add(review.userId)
      relinked++
    }
    return relinked
  }

  /**
   * Average of public ratings and number of public ratings per entity
   *
   * @param {ReviewEntityType} entityType
   * @param {string[]} entityIds
   * @returns {Promise<Map<string, {averageRating:number, ratingCount:number}>>}
   */
  static async getPublicRatingStats(entityType, entityIds) {
    const stats = new Map()
    if (!entityIds.length) return stats

    const rows = await this.findAll({
      where: {
        entityType,
        entityId: entityIds,
        publicRating: { [Op.ne]: null }
      },
      attributes: ['entityId', [this.sequelize.fn('AVG', this.sequelize.col('publicRating')), 'averageRating'], [this.sequelize.fn('COUNT', this.sequelize.col('publicRating')), 'ratingCount']],
      group: ['entityId'],
      raw: true
    })
    for (const row of /** @type {any[]} */ (rows)) {
      stats.set(row.entityId, {
        averageRating: Math.round(Number(row.averageRating) * 10) / 10,
        ratingCount: Number(row.ratingCount)
      })
    }
    return stats
  }

  /**
   * Book library item ids the user has finished but not rated, most recently finished first
   *
   * @param {string} userId
   * @param {string} libraryId
   * @returns {Promise<string[]>}
   */
  static async getFinishedUnratedLibraryItemIds(userId, libraryId) {
    const rows = await this.sequelize.query(
      `SELECT li.id FROM mediaProgresses mp
       INNER JOIN libraryItems li ON li.mediaId = mp.mediaItemId AND li.mediaType = 'book'
       WHERE mp.userId = :userId AND mp.mediaItemType = 'book' AND mp.isFinished = 1 AND li.libraryId = :libraryId
       AND NOT EXISTS (
         SELECT 1 FROM reviews r WHERE r.userId = :userId AND r.entityType = 'book' AND r.entityId = mp.mediaItemId
         AND (r.publicRating IS NOT NULL OR r.privateRating IS NOT NULL)
       )
       ORDER BY mp.finishedAt DESC`,
      {
        replacements: { userId, libraryId },
        type: this.sequelize.QueryTypes.SELECT
      }
    )
    return /** @type {{id:string}[]} */ (rows).map((row) => row.id)
  }

  /**
   * "Finished, not yet rated" shelf for the library home page
   *
   * @param {import('./Library')} library
   * @param {import('./User')} user
   * @param {number} limit
   * @returns {Promise<{libraryItems:object[], count:number}>}
   */
  static async getFinishedUnratedShelf(library, user, limit) {
    if (!global.ServerSettings.reviewsEnabled || !library.isBook) return { libraryItems: [], count: 0 }

    const libraryItemIds = await this.getFinishedUnratedLibraryItemIds(user.id, library.id)
    if (!libraryItemIds.length) return { libraryItems: [], count: 0 }

    // Load extra in case some are not accessible to the user (tags, explicit)
    /** @type {typeof import('./LibraryItem')} */
    const libraryItemModel = this.sequelize.models.libraryItem
    const libraryItems = await libraryItemModel.findAllExpandedWhere({ id: libraryItemIds.slice(0, limit * 2) })
    const accessible = libraryItems.filter((li) => user.checkCanAccessLibraryItem(li))
    accessible.sort((a, b) => libraryItemIds.indexOf(a.id) - libraryItemIds.indexOf(b.id))

    return {
      libraryItems: accessible.slice(0, limit).map((li) => li.toOldJSONMinified()),
      count: libraryItemIds.length
    }
  }

  /**
   * Review as seen by its owner (public and private parts)
   */
  toJSONForOwner() {
    return {
      id: this.id,
      entityType: this.entityType,
      entityId: this.entityId,
      title: this.title,
      authorName: this.authorName,
      publicRating: this.publicRating,
      publicReview: this.publicReview,
      privateRating: this.privateRating,
      privateNotes: this.privateNotes,
      createdAt: this.createdAt?.valueOf(),
      updatedAt: this.updatedAt?.valueOf()
    }
  }

  /**
   * Review as seen by other users (public part only). Requires user to be loaded.
   */
  toJSONForPublic() {
    return {
      id: this.id,
      userId: this.userId,
      username: this.user?.username || null,
      rating: this.publicRating,
      review: this.publicReview,
      updatedAt: this.updatedAt?.valueOf()
    }
  }

  /**
   * Initialize model
   * @param {import('../Database').sequelize} sequelize
   */
  static init(sequelize) {
    super.init(
      {
        id: {
          type: DataTypes.UUID,
          defaultValue: DataTypes.UUIDV4,
          primaryKey: true
        },
        entityType: {
          type: DataTypes.STRING,
          allowNull: false
        },
        // No foreign key, see class description
        entityId: {
          type: DataTypes.UUID,
          allowNull: false
        },
        title: DataTypes.STRING,
        authorName: DataTypes.STRING,
        isbn: DataTypes.STRING,
        asin: DataTypes.STRING,
        publicRating: DataTypes.INTEGER,
        publicReview: DataTypes.TEXT,
        privateRating: DataTypes.INTEGER,
        privateNotes: DataTypes.TEXT
      },
      {
        sequelize,
        modelName: 'review',
        indexes: [
          {
            unique: true,
            fields: ['userId', 'entityType', 'entityId']
          },
          {
            fields: ['entityType', 'entityId']
          }
        ]
      }
    )

    const { user } = sequelize.models
    user.hasMany(Review, {
      onDelete: 'CASCADE'
    })
    Review.belongsTo(user)
  }
}

module.exports = Review

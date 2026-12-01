const { DataTypes, Model, Op } = require('sequelize')

/**
 * A user's rating and review of a book, podcast, author or series.
 *
 * Each review has two optional parts:
 * - public: rating + review text, visible to other users who can access the entity
 * - private: rating + notes, only ever visible to the review's owner
 *
 * entityId is a book, podcast, author or series id, so there is no foreign key to the entity.
 * Reviews are removed with their entity the same way media progress is: explicitly
 * when a library item is deleted, and by removeOrphaned for authors and series.
 *
 * @typedef {'book'|'podcast'|'author'|'series'} ReviewEntityType
 */

const ENTITY_TYPES = ['book', 'podcast', 'author', 'series']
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
   * Remove reviews of books, podcasts, authors and series that no longer exist
   *
   * @returns {Promise<number>} number of reviews removed
   */
  static async removeOrphaned() {
    let numRemoved = 0
    for (const entityType of ENTITY_TYPES) {
      const tableName = this.sequelize.models[entityType].getTableName()
      numRemoved += await this.destroy({
        where: {
          entityType,
          entityId: { [Op.notIn]: this.sequelize.literal(`(SELECT id FROM ${tableName})`) }
        }
      })
    }
    return numRemoved
  }

  /**
   * Average and number of the other users' public ratings per entity, and how many of them wrote a public review.
   * The user's own review is left out, so the average says what everyone else thinks.
   *
   * @param {ReviewEntityType[]} entityTypes
   * @param {string[]} entityIds
   * @param {string} userId the user asking
   * @returns {Promise<Map<string, {averageRating:number|null, ratingCount:number, reviewCount:number}>>} keyed by entity id
   */
  static async getPublicRatingStats(entityTypes, entityIds, userId) {
    const stats = new Map()
    if (!entityIds.length) return stats

    const rows = await this.findAll({
      where: {
        entityType: entityTypes,
        entityId: entityIds,
        userId: { [Op.ne]: userId },
        [Op.or]: [{ publicRating: { [Op.ne]: null } }, { publicReview: { [Op.ne]: null } }]
      },
      attributes: ['entityId', [this.sequelize.fn('AVG', this.sequelize.col('publicRating')), 'averageRating'], [this.sequelize.fn('COUNT', this.sequelize.col('publicRating')), 'ratingCount'], [this.sequelize.fn('COUNT', this.sequelize.col('publicReview')), 'reviewCount']],
      group: ['entityId'],
      raw: true
    })
    for (const row of /** @type {any[]} */ (rows)) {
      const ratingCount = Number(row.ratingCount)
      stats.set(row.entityId, {
        averageRating: ratingCount ? Math.round(Number(row.averageRating) * 10) / 10 : null,
        ratingCount,
        reviewCount: Number(row.reviewCount)
      })
    }
    return stats
  }

  /**
   * Ratings of every book, podcast, author or series in a library: the user's own ratings and the average of the
   * other users' public ratings, with how many of the others wrote a public review and whether the user wrote a
   * review or notes of their own. Other users' private ratings and notes are never included.
   *
   * @param {ReviewEntityType} entityType
   * @param {string} libraryId
   * @param {string} userId
   * @returns {Promise<{id:string, myPublicRating:number|null, myPrivateRating:number|null, averageRating:number|null, ratingCount:number, reviewCount:number, myHasPublicReview:boolean, myHasPrivateNotes:boolean}[]>}
   */
  static async getLibraryRatings(entityType, libraryId, userId) {
    const { author, series, libraryItem } = this.sequelize.models
    // Authors and series belong to a library directly, books and podcasts through their library item
    const libraryModel = { author, series }[entityType]
    const entityIdsInLibrary = libraryModel ? `SELECT id FROM ${libraryModel.getTableName()} WHERE libraryId = :libraryId` : `SELECT mediaId FROM ${libraryItem.getTableName()} WHERE libraryId = :libraryId`
    const myRating = (column) => this.sequelize.literal(`MAX(CASE WHEN userId = :userId THEN ${column} END)`)
    const othersPublicRating = 'CASE WHEN userId != :userId THEN publicRating END'
    const othersPublicReview = 'CASE WHEN userId != :userId THEN publicReview END'
    const myText = (column) => this.sequelize.literal(`MAX(CASE WHEN userId = :userId AND ${column} IS NOT NULL THEN 1 ELSE 0 END)`)

    const rows = await this.findAll({
      where: {
        entityType,
        entityId: { [Op.in]: this.sequelize.literal(`(${entityIdsInLibrary})`) },
        [Op.or]: [{ publicRating: { [Op.ne]: null } }, { publicReview: { [Op.ne]: null } }, { userId }]
      },
      attributes: [
        'entityId',
        [this.sequelize.literal(`AVG(${othersPublicRating})`), 'averageRating'],
        [this.sequelize.literal(`COUNT(${othersPublicRating})`), 'ratingCount'],
        [this.sequelize.literal(`COUNT(${othersPublicReview})`), 'reviewCount'],
        [myRating('publicRating'), 'myPublicRating'],
        [myRating('privateRating'), 'myPrivateRating'],
        [myText('publicReview'), 'myHasPublicReview'],
        [myText('privateNotes'), 'myHasPrivateNotes']
      ],
      group: ['entityId'],
      replacements: { libraryId, userId },
      raw: true
    })
    return (
      /** @type {any[]} */ (rows)
        // The user's own notes or review count even without stars, so lists can show that they wrote something
        .filter((row) => row.ratingCount || row.myPublicRating || row.myPrivateRating || row.myHasPublicReview || row.myHasPrivateNotes)
        .map((row) => ({
          id: row.entityId,
          myPublicRating: row.myPublicRating,
          myPrivateRating: row.myPrivateRating,
          averageRating: row.ratingCount ? Math.round(Number(row.averageRating) * 10) / 10 : null,
          ratingCount: Number(row.ratingCount),
          reviewCount: Number(row.reviewCount),
          myHasPublicReview: !!row.myHasPublicReview,
          myHasPrivateNotes: !!row.myHasPrivateNotes
        }))
    )
  }

  /**
   * Review as seen by its owner (public and private parts)
   */
  toJSONForOwner() {
    return {
      id: this.id,
      entityType: this.entityType,
      entityId: this.entityId,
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

const { Request, Response, NextFunction } = require('express')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const libraryItemsBookFilters = require('../utils/queries/libraryItemsBookFilters')
const libraryItemsPodcastFilters = require('../utils/queries/libraryItemsPodcastFilters')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef ReviewEntityObject
 * @property {import('../models/Review').ReviewEntityType} reviewEntityType
 * @property {import('../models/Book')|import('../models/Podcast')|import('../models/Author')|import('../models/Series')} reviewEntity
 * @property {{entityType:import('../models/Review').ReviewEntityType, entity:any}[]} reviewRelatedEntities Authors and series shown alongside the entity's reviews
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 * @typedef {RequestWithUser & ReviewEntityObject} RequestWithReviewEntity
 */

/**
 * Validate an optional 1-5 star rating
 *
 * @param {*} value
 * @returns {{valid:boolean, value:number|null}}
 */
function parseRating(value) {
  if (value === null || value === undefined) return { valid: true, value: null }
  if (!Number.isInteger(value) || value < 1 || value > 5) return { valid: false, value: null }
  return { valid: true, value }
}

/**
 * Validate optional review text. Empty strings are stored as null.
 *
 * @param {*} value
 * @returns {{valid:boolean, value:string|null}}
 */
function parseText(value) {
  if (value === null || value === undefined) return { valid: true, value: null }
  if (typeof value !== 'string' || value.length > Database.reviewModel.maxTextLength) return { valid: false, value: null }
  return { valid: true, value: value.trim() || null }
}

/**
 * Leaves out the ratings of books or podcasts the user is not allowed to see
 *
 * @param {import('../models/User')} user
 * @param {'book'|'podcast'} mediaType
 * @param {{id:string}[]} ratings
 */
async function removeInaccessible(user, mediaType, ratings) {
  const permissions = mediaType === 'book' ? libraryItemsBookFilters.getUserPermissionBookWhereQuery(user) : libraryItemsPodcastFilters.getUserPermissionPodcastWhereQuery(user)
  const permissionWhere = permissions.bookWhere || permissions.podcastWhere
  if (!permissionWhere.length || !ratings.length) return ratings

  const accessible = await Database[`${mediaType}Model`].findAll({
    attributes: ['id'],
    where: [{ id: ratings.map((rating) => rating.id) }, ...permissionWhere],
    replacements: permissions.replacements,
    raw: true
  })
  const accessibleIds = new Set(accessible.map((media) => media.id))
  return ratings.filter((rating) => accessibleIds.has(rating.id))
}

class ReviewController {
  constructor() {}

  /**
   * GET: /api/reviews/:entityType/:entityId
   * The user's own review, other users' public reviews and the average of their public ratings,
   * plus the user's ratings of related authors and series
   *
   * @param {RequestWithReviewEntity} req
   * @param {Response} res
   */
  async getForEntity(req, res) {
    const { reviewEntityType: entityType, reviewEntity: entity, reviewRelatedEntities: related } = req
    const relatedTypes = [...new Set(related.map((r) => r.entityType))]
    const relatedIds = related.map((r) => r.entity.id)

    const reviews = await Database.reviewModel.findAll({
      where: { entityType, entityId: entity.id },
      include: { model: Database.userModel, attributes: ['id', 'username'] },
      order: [['updatedAt', 'DESC']]
    })
    const myRelatedReviews = related.length
      ? await Database.reviewModel.findAll({
          where: { userId: req.user.id, entityType: relatedTypes, entityId: relatedIds }
        })
      : []
    const stats = await Database.reviewModel.getPublicRatingStats([entityType, ...relatedTypes], [entity.id, ...relatedIds], req.user.id)

    const mine = reviews.find((review) => review.userId === req.user.id)
    const publicReviews = reviews.filter((review) => review.userId !== req.user.id && (review.publicRating || review.publicReview))

    res.json({
      entityType,
      entityId: entity.id,
      name: entity.title || entity.name,
      mine: mine?.toJSONForOwner() || null,
      reviews: publicReviews.map((review) => review.toJSONForPublic()),
      averageRating: stats.get(entity.id)?.averageRating ?? null,
      ratingCount: stats.get(entity.id)?.ratingCount ?? 0,
      related: related.map((r) => {
        const myReview = myRelatedReviews.find((review) => review.entityId === r.entity.id)
        return {
          entityType: r.entityType,
          entityId: r.entity.id,
          name: r.entity.name,
          myPublicRating: myReview?.publicRating ?? null,
          myPrivateRating: myReview?.privateRating ?? null,
          averageRating: stats.get(r.entity.id)?.averageRating ?? null,
          ratingCount: stats.get(r.entity.id)?.ratingCount ?? 0,
          reviewCount: stats.get(r.entity.id)?.reviewCount ?? 0,
          myHasPublicReview: !!myReview?.publicReview,
          myHasPrivateNotes: !!myReview?.privateNotes
        }
      })
    })
  }

  /**
   * PUT: /api/reviews/:entityType/:entityId
   * Create or replace the user's review. Clearing every field removes the review.
   *
   * @param {RequestWithReviewEntity} req
   * @param {Response} res
   */
  async updateForEntity(req, res) {
    const { reviewEntityType: entityType, reviewEntity: entity } = req
    const body = req.body || {}

    const publicRating = parseRating(body.publicRating)
    const privateRating = parseRating(body.privateRating)
    const publicReview = parseText(body.publicReview)
    const privateNotes = parseText(body.privateNotes)
    if (!publicRating.valid || !privateRating.valid || !publicReview.valid || !privateNotes.valid) {
      Logger.warn(`[ReviewController] updateForEntity: Invalid review payload from user "${req.user.username}"`)
      return res.status(400).send('Invalid review')
    }

    const where = { userId: req.user.id, entityType, entityId: entity.id }
    const existing = await Database.reviewModel.findOne({ where })

    const values = {
      publicRating: publicRating.value,
      publicReview: publicReview.value,
      privateRating: privateRating.value,
      privateNotes: privateNotes.value
    }
    const isEmpty = Object.values(values).every((value) => value === null)

    if (isEmpty) {
      if (existing) await existing.destroy()
      return res.json({ review: null })
    }

    let review
    if (existing) {
      review = await existing.update(values)
    } else {
      try {
        review = await Database.reviewModel.create({ ...values, ...where })
      } catch (error) {
        // The user saved this review from elsewhere at the same moment, so update that one
        if (error.name !== 'SequelizeUniqueConstraintError') throw error
        const createdElsewhere = await Database.reviewModel.findOne({ where })
        if (!createdElsewhere) throw error
        review = await createdElsewhere.update(values)
      }
    }
    res.json({ review: review.toJSONForOwner() })
  }

  /**
   * DELETE: /api/reviews/:entityType/:entityId
   *
   * @param {RequestWithReviewEntity} req
   * @param {Response} res
   */
  async deleteForEntity(req, res) {
    await Database.reviewModel.destroy({
      where: { userId: req.user.id, entityType: req.reviewEntityType, entityId: req.reviewEntity.id }
    })
    res.sendStatus(200)
  }

  /**
   * GET: /api/libraries/:id/ratings
   * Ratings of the library's books or podcasts and of its authors and series, for showing next to them in lists.
   * Kept out of the library item requests so those stay as fast as they are without reviews.
   *
   * @param {RequestWithUser & {library:import('../models/Library')}} req
   * @param {Response} res
   */
  async getLibraryRatings(req, res) {
    const { library, user } = req

    const itemRatings = await Database.reviewModel.getLibraryRatings(library.mediaType, library.id, user.id)
    const items = await removeInaccessible(user, library.mediaType, itemRatings)

    const isBookLibrary = library.mediaType === 'book'
    const authorRatings = isBookLibrary ? await Database.reviewModel.getLibraryRatings('author', library.id, user.id) : []
    const series = isBookLibrary ? await Database.reviewModel.getLibraryRatings('series', library.id, user.id) : []
    const authors = await Database.authorModel.findAll({
      attributes: ['id', 'name'],
      where: { id: authorRatings.map((rating) => rating.id) },
      raw: true
    })

    res.json({
      items,
      // Lists name a book's authors as text, usually as their names and as "Last, First" when sorted that way
      authors: authorRatings.map((rating) => {
        const name = authors.find((author) => author.id === rating.id)?.name
        return { ...rating, name, lastFirst: Database.authorModel.getLastFirst(name) }
      }),
      series
    })
  }

  /**
   * DELETE: /api/reviews/:id
   * Admins can remove the public part of any user's review. The private part stays with its owner.
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async removePublic(req, res) {
    if (!req.user.isAdminOrUp) {
      Logger.error(`[ReviewController] Non-admin user "${req.user.username}" attempted to remove a public review`)
      return res.sendStatus(403)
    }

    const review = await Database.reviewModel.findByPk(req.params.id)
    if (!review) return res.sendStatus(404)

    if (review.privateRating || review.privateNotes) {
      await review.update({ publicRating: null, publicReview: null })
    } else {
      await review.destroy()
    }
    res.sendStatus(200)
  }

  /**
   * PATCH: /api/reviews/settings
   * Settings for the current user
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateSettings(req, res) {
    const { promptOnFinish } = req.body || {}
    if (typeof promptOnFinish !== 'boolean') {
      return res.status(400).send('Invalid promptOnFinish')
    }
    await req.user.update({ extraData: { ...req.user.extraData, reviewPromptOnFinish: promptOnFinish } })

    SocketAuthority.clientEmitter(req.user.id, 'user_updated', req.user.toOldJSONForBrowser())

    res.json({ promptOnFinish })
  }

  /**
   * Checks reviews are enabled
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  enabledMiddleware(req, res, next) {
    if (!global.ServerSettings.reviewsEnabled) return res.sendStatus(404)
    next()
  }

  /**
   * Loads the entity being reviewed and checks the user can access it
   *
   * @param {RequestWithReviewEntity} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  async entityMiddleware(req, res, next) {
    if (!global.ServerSettings.reviewsEnabled) return res.sendStatus(404)

    const entityType = /** @type {import('../models/Review').ReviewEntityType} */ (req.params.entityType)
    if (!Database.reviewModel.entityTypes.includes(entityType)) return res.sendStatus(404)

    if (req.method !== 'GET' && req.user.isGuest) {
      Logger.warn(`[ReviewController] Guest user "${req.user.username}" attempted to change a review`)
      return res.sendStatus(403)
    }

    /** @type {{entityType:import('../models/Review').ReviewEntityType, entity:any}[]} */
    let relatedEntities = []
    let entity = null

    if (entityType === 'book' || entityType === 'podcast') {
      const libraryItem = await Database.libraryItemModel.findOneExpanded({ mediaId: req.params.entityId })
      if (!libraryItem || libraryItem.mediaType !== entityType || !req.user.checkCanAccessLibraryItem(libraryItem)) return res.sendStatus(404)
      entity = libraryItem.media
      relatedEntities = [...(entity.authors || []).map((author) => ({ entityType: 'author', entity: author })), ...(entity.series || []).map((series) => ({ entityType: 'series', entity: series }))]
    } else if (entityType === 'author') {
      entity = await Database.authorModel.findByPk(req.params.entityId)
      if (!entity || !req.user.checkCanAccessLibrary(entity.libraryId)) return res.sendStatus(404)
    } else {
      entity = await Database.seriesModel.findByPk(req.params.entityId)
      if (!entity || !req.user.checkCanAccessLibrary(entity.libraryId)) return res.sendStatus(404)
      const libraryItems = await libraryItemsBookFilters.getLibraryItemsForSeries(entity, req.user)
      if (!libraryItems.length) return res.sendStatus(404)
      // Authors of the books in the series
      const authors = new Map()
      for (const libraryItem of libraryItems) {
        for (const author of libraryItem.media?.authors || []) authors.set(author.id, author)
      }
      relatedEntities = [...authors.values()].map((author) => ({ entityType: 'author', entity: author }))
    }

    req.reviewEntityType = entityType
    req.reviewEntity = entity
    req.reviewRelatedEntities = relatedEntities
    next()
  }
}
module.exports = new ReviewController()

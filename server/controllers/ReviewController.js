const { Request, Response, NextFunction } = require('express')
const Logger = require('../Logger')
const Database = require('../Database')
const libraryItemsBookFilters = require('../utils/queries/libraryItemsBookFilters')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef ReviewEntityObject
 * @property {import('../models/Review').ReviewEntityType} reviewEntityType
 * @property {import('../models/Book')|import('../models/Author')|import('../models/Series')} reviewEntity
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
 * The user's ratings and the public average for related authors and series
 *
 * @param {import('../models/User')} user
 * @param {{entityType:import('../models/Review').ReviewEntityType, entity:any}[]} relatedEntities
 */
async function getRelatedSummaries(user, relatedEntities) {
  if (!relatedEntities?.length) return []

  const summaries = []
  for (const { entityType, entity } of relatedEntities) {
    await Database.reviewModel.relinkOrphans(entityType, entity.id, Database.reviewModel.getSnapshot(entityType, entity))
    const mine = await Database.reviewModel.findOne({
      where: { userId: user.id, entityType, entityId: entity.id }
    })
    const stats = (await Database.reviewModel.getPublicRatingStats(entityType, [entity.id])).get(entity.id)
    summaries.push({
      entityType,
      entityId: entity.id,
      name: entity.name,
      myPublicRating: mine?.publicRating ?? null,
      myPrivateRating: mine?.privateRating ?? null,
      averageRating: stats?.averageRating ?? null,
      ratingCount: stats?.ratingCount ?? 0
    })
  }
  return summaries
}

class ReviewController {
  constructor() {}

  /**
   * GET: /api/reviews/:entityType/:entityId
   * The user's own review, other users' public reviews and the public rating average,
   * plus the user's ratings of related authors and series
   *
   * @param {RequestWithReviewEntity} req
   * @param {Response} res
   */
  async getForEntity(req, res) {
    const { reviewEntityType: entityType, reviewEntity: entity } = req

    await Database.reviewModel.relinkOrphans(entityType, entity.id, Database.reviewModel.getSnapshot(entityType, entity))

    const reviews = await Database.reviewModel.findAll({
      where: { entityType, entityId: entity.id },
      include: { model: Database.userModel, attributes: ['id', 'username'] },
      order: [['updatedAt', 'DESC']]
    })
    const mine = reviews.find((review) => review.userId === req.user.id)
    const publicReviews = reviews.filter((review) => review.userId !== req.user.id && (review.publicRating || review.publicReview))
    const stats = await Database.reviewModel.getPublicRatingStats(entityType, [entity.id])

    res.json({
      entityType,
      entityId: entity.id,
      mine: mine?.toJSONForOwner() || null,
      reviews: publicReviews.map((review) => review.toJSONForPublic()),
      averageRating: stats.get(entity.id)?.averageRating ?? null,
      ratingCount: stats.get(entity.id)?.ratingCount ?? 0,
      related: await getRelatedSummaries(req.user, req.reviewRelatedEntities)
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

    const existing = await Database.reviewModel.findOne({
      where: { userId: req.user.id, entityType, entityId: entity.id }
    })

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

    const snapshot = Database.reviewModel.getSnapshot(entityType, entity)
    let review
    if (existing) {
      review = await existing.update({ ...values, ...snapshot })
    } else {
      review = await Database.reviewModel.create({ ...values, ...snapshot, entityType, entityId: entity.id, userId: req.user.id })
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
   * GET: /api/reviews/settings
   * Settings for the current user
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getSettings(req, res) {
    res.json({
      promptOnFinish: req.user.extraData?.reviewPromptOnFinish !== false
    })
  }

  /**
   * PATCH: /api/reviews/settings
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateSettings(req, res) {
    const { promptOnFinish } = req.body || {}
    if (typeof promptOnFinish !== 'boolean') {
      return res.status(400).send('Invalid promptOnFinish')
    }
    req.user.extraData = { ...(req.user.extraData || {}), reviewPromptOnFinish: promptOnFinish }
    req.user.changed('extraData', true)
    await req.user.save()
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

    if (entityType === 'book') {
      const libraryItem = await Database.libraryItemModel.findOneExpanded({ mediaId: req.params.entityId })
      if (!libraryItem || libraryItem.mediaType !== 'book' || !req.user.checkCanAccessLibraryItem(libraryItem)) return res.sendStatus(404)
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

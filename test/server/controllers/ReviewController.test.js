const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const ApiRouter = require('../../../server/routers/ApiRouter')
const ReviewController = require('../../../server/controllers/ReviewController')
const libraryFilters = require('../../../server/utils/queries/libraryFilters')
const ApiCacheManager = require('../../../server/managers/ApiCacheManager')
const CacheManager = require('../../../server/managers/CacheManager')
const Auth = require('../../../server/Auth')
const Logger = require('../../../server/Logger')
const SocketAuthority = require('../../../server/SocketAuthority')

describe('ReviewController', () => {
  /** @type {ApiRouter} */
  let apiRouter
  let library
  let libraryFolder
  let book
  let libraryItem
  let author
  let series
  let user
  let otherUser

  const permissions = { accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true, update: true, delete: true }

  async function createBook(title, { asin = null, authorName = 'Test Author', seriesName = null } = {}) {
    const newBook = await Database.bookModel.create({ title, asin, explicit: false, audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
    const newLibraryItem = await Database.libraryItemModel.create({ libraryFiles: [], mediaId: newBook.id, mediaType: 'book', libraryId: library.id, libraryFolderId: libraryFolder.id })
    let newAuthor = await Database.authorModel.findOne({ where: { name: authorName, libraryId: library.id } })
    if (!newAuthor) newAuthor = await Database.authorModel.create({ name: authorName, libraryId: library.id })
    await Database.bookAuthorModel.create({ bookId: newBook.id, authorId: newAuthor.id })
    let newSeries = null
    if (seriesName) {
      newSeries = await Database.seriesModel.create({ name: seriesName, libraryId: library.id })
      await Database.bookSeriesModel.create({ bookId: newBook.id, seriesId: newSeries.id })
    }
    return { book: newBook, libraryItem: newLibraryItem, author: newAuthor, series: newSeries }
  }

  async function createPodcast(title) {
    const podcastLibrary = await Database.libraryModel.create({ name: 'Podcast Library', mediaType: 'podcast' })
    const podcastFolder = await Database.libraryFolderModel.create({ path: '/podcasts', libraryId: podcastLibrary.id })
    const podcast = await Database.podcastModel.create({ title, explicit: false, tags: [], genres: [] })
    const podcastLibraryItem = await Database.libraryItemModel.create({ libraryFiles: [], mediaId: podcast.id, mediaType: 'podcast', libraryId: podcastLibrary.id, libraryFolderId: podcastFolder.id })
    return { podcast, podcastLibraryItem, podcastLibrary }
  }

  function fakeRes() {
    return {
      status: sinon.stub().returnsThis(),
      send: sinon.spy(),
      sendStatus: sinon.spy(),
      json: sinon.spy()
    }
  }

  /**
   * Run the entity middleware, then the handler if the middleware passed
   */
  async function call(handler, reqUser, method, entityType, entityId, body = {}) {
    const req = { method, user: reqUser, params: { entityType, entityId }, body }
    const res = fakeRes()
    let passed = false
    await ReviewController.entityMiddleware.bind(apiRouter)(req, res, () => (passed = true))
    if (passed) await handler.bind(apiRouter)(req, res)
    return res
  }

  beforeEach(async () => {
    global.ServerSettings = { reviewsEnabled: true }
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    apiRouter = new ApiRouter({
      auth: new Auth(),
      apiCacheManager: new ApiCacheManager()
    })

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'debug')

    library = await Database.libraryModel.create({ name: 'Test Library', mediaType: 'book' })
    libraryFolder = await Database.libraryFolderModel.create({ path: '/test', libraryId: library.id })
    ;({ book, libraryItem, author, series } = await createBook('Test Book', { asin: 'B000TEST01', seriesName: 'Test Series' }))

    user = await Database.userModel.create({ username: 'reader', type: 'user', isActive: true, permissions })
    otherUser = await Database.userModel.create({ username: 'other', type: 'user', isActive: true, permissions })
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  describe('updateForEntity', () => {
    it('should create a review with public and private parts', async () => {
      const res = await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4, publicReview: ' Great story ', privateRating: 2, privateNotes: 'Author waffles' })

      expect(res.json.calledOnce).to.be.true
      const { review } = res.json.firstCall.args[0]
      expect(review.publicRating).to.equal(4)
      expect(review.publicReview).to.equal('Great story')
      expect(review.privateRating).to.equal(2)
      expect(review.privateNotes).to.equal('Author waffles')
    })

    it('should replace an existing review instead of adding a second one', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 5 })

      const reviews = await Database.reviewModel.findAll({ where: { userId: user.id } })
      expect(reviews).to.have.length(1)
      expect(reviews[0].publicRating).to.equal(5)
    })

    it('should keep one review when it is saved twice at the same moment', async () => {
      const results = await Promise.all([call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 }), call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })])

      expect(results.every((res) => res.json.firstCall.args[0].review.publicRating === 4)).to.be.true
      expect(await Database.reviewModel.count()).to.equal(1)
    })

    it('should remove the review when every field is cleared', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      const res = await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: null, publicReview: '  ' })

      expect(res.json.firstCall.args[0].review).to.be.null
      expect(await Database.reviewModel.count()).to.equal(0)
    })

    it('should reject invalid ratings and text', async () => {
      for (const body of [{ publicRating: 6 }, { privateRating: 0 }, { publicRating: 3.5 }, { publicRating: '4' }, { publicReview: 'x'.repeat(10001) }, { privateNotes: 42 }]) {
        const res = await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, body)
        expect(res.status.calledWith(400), JSON.stringify(body)).to.be.true
      }
      expect(await Database.reviewModel.count()).to.equal(0)
    })

    it('should review authors and series', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { privateRating: 5 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'series', series.id, { publicRating: 3 })

      const authorReview = await Database.reviewModel.findOne({ where: { entityType: 'author' } })
      expect(authorReview).to.include({ entityId: author.id, privateRating: 5 })
      const seriesReview = await Database.reviewModel.findOne({ where: { entityType: 'series' } })
      expect(seriesReview).to.include({ entityId: series.id, publicRating: 3 })
    })
  })

  describe('getForEntity', () => {
    it('should keep private parts private and average the other users public ratings', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4, publicReview: 'Great', privateRating: 1, privateNotes: 'Secret' })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 2, privateNotes: 'Other secret' })

      const res = await call(ReviewController.getForEntity, otherUser, 'GET', 'book', book.id)
      const payload = res.json.firstCall.args[0]

      expect(payload.mine.privateNotes).to.equal('Other secret')
      expect(payload.reviews).to.have.length(1)
      expect(payload.reviews[0]).to.deep.include({ username: 'reader', rating: 4, review: 'Great' })
      expect(JSON.stringify(payload.reviews)).to.not.include('Secret')
      // The rating of the user asking is left out of the average
      expect(payload.averageRating).to.equal(4)
      expect(payload.ratingCount).to.equal(1)
    })

    it('should not list another user review that only has private parts', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { privateRating: 5, privateNotes: 'Mine only' })

      const res = await call(ReviewController.getForEntity, otherUser, 'GET', 'book', book.id)
      const payload = res.json.firstCall.args[0]
      expect(payload.reviews).to.have.length(0)
      expect(payload.ratingCount).to.equal(0)
    })

    it('should return the name of the book, author or series', async () => {
      const names = []
      for (const [entityType, entity] of [
        ['book', book],
        ['author', author],
        ['series', series]
      ]) {
        const res = await call(ReviewController.getForEntity, user, 'GET', entityType, entity.id)
        names.push(res.json.firstCall.args[0].name)
      }
      expect(names).to.deep.equal(['Test Book', 'Test Author', 'Test Series'])
    })

    it('should include the user ratings of the book author and series', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { publicRating: 5, privateRating: 2 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'series', series.id, { privateRating: 4 })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'series', series.id, { publicRating: 2 })

      const res = await call(ReviewController.getForEntity, user, 'GET', 'book', book.id)
      const { related } = res.json.firstCall.args[0]

      expect(related).to.have.length(2)
      expect(related.find((r) => r.entityType === 'author')).to.deep.include({ entityId: author.id, name: 'Test Author', myPublicRating: 5, myPrivateRating: 2, averageRating: null, ratingCount: 0 })
      expect(related.find((r) => r.entityType === 'series')).to.deep.include({ entityId: series.id, name: 'Test Series', myPublicRating: null, myPrivateRating: 4, averageRating: 2, ratingCount: 1 })
    })

    it('should count the written reviews of related authors and series and say whether the user wrote one', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { publicRating: 5, publicReview: 'Favourite', privateNotes: 'Read more' })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'series', series.id, { publicRating: 2, publicReview: 'Slow' })

      const res = await call(ReviewController.getForEntity, user, 'GET', 'book', book.id)
      const { related } = res.json.firstCall.args[0]

      expect(related.find((r) => r.entityType === 'author')).to.deep.include({ reviewCount: 0, myHasPublicReview: true, myHasPrivateNotes: true })
      expect(related.find((r) => r.entityType === 'series')).to.deep.include({ averageRating: 2, ratingCount: 1, reviewCount: 1, myHasPublicReview: false, myHasPrivateNotes: false })
    })

    it('should include the authors of the books on a series', async () => {
      const res = await call(ReviewController.getForEntity, user, 'GET', 'series', series.id)
      const { related } = res.json.firstCall.args[0]
      expect(related.map((r) => r.entityId)).to.deep.equal([author.id])
    })
  })

  describe('podcasts', () => {
    it('should review a podcast and return its title', async () => {
      const { podcast } = await createPodcast('Test Podcast')
      await call(ReviewController.updateForEntity, user, 'PUT', 'podcast', podcast.id, { publicRating: 4, privateNotes: 'Good for the commute' })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'podcast', podcast.id, { publicRating: 2 })

      const res = await call(ReviewController.getForEntity, user, 'GET', 'podcast', podcast.id)
      const payload = res.json.firstCall.args[0]
      expect(payload).to.include({ entityType: 'podcast', name: 'Test Podcast', averageRating: 2, ratingCount: 1 })
      expect(payload.mine).to.include({ publicRating: 4, privateNotes: 'Good for the commute' })
      expect(payload.related).to.deep.equal([])
    })

    it('should return 404 when a book is reviewed as a podcast or a podcast as a book', async () => {
      const { podcast } = await createPodcast('Test Podcast')
      expect((await call(ReviewController.getForEntity, user, 'GET', 'podcast', book.id)).sendStatus.calledWith(404)).to.be.true
      expect((await call(ReviewController.getForEntity, user, 'GET', 'book', podcast.id)).sendStatus.calledWith(404)).to.be.true
    })

    it('should return 404 when the user cannot access the podcast library', async () => {
      const { podcast } = await createPodcast('Test Podcast')
      const restricted = await Database.userModel.create({ username: 'restricted', type: 'user', isActive: true, permissions: { ...permissions, accessAllLibraries: false, librariesAccessible: [library.id] } })
      const res = await call(ReviewController.getForEntity, restricted, 'GET', 'podcast', podcast.id)
      expect(res.sendStatus.calledWith(404)).to.be.true
    })

    it('should delete the reviews of a podcast when its library item is deleted', async () => {
      sinon.stub(CacheManager, 'purgeCoverCache').resolves()
      const { podcast, podcastLibraryItem, podcastLibrary } = await createPodcast('Test Podcast')
      await call(ReviewController.updateForEntity, user, 'PUT', 'podcast', podcast.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 5 })

      await apiRouter.handleDeleteLibraryItem(podcastLibraryItem.id, [], podcastLibrary.id)

      const remaining = await Database.reviewModel.findAll()
      expect(remaining.map((r) => r.entityType)).to.deep.equal(['book'])
    })
  })

  describe('getLibraryRatings', () => {
    async function getLibraryRatings(reqUser, reqLibrary = library) {
      const res = fakeRes()
      await ReviewController.getLibraryRatings.bind(apiRouter)({ user: reqUser, library: reqLibrary }, res)
      return res.json.firstCall.args[0]
    }

    it('should return the user ratings and the average of the other users of each book, author and series', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4, privateRating: 2 })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 1, privateRating: 5 })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'author', author.id, { publicRating: 3 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'series', series.id, { privateRating: 5 })

      const payload = await getLibraryRatings(user)
      expect(payload.items).to.deep.equal([{ id: book.id, myPublicRating: 4, myPrivateRating: 2, averageRating: 1, ratingCount: 1, reviewCount: 0, myHasPublicReview: false, myHasPrivateNotes: false }])
      expect(payload.authors).to.deep.equal([{ id: author.id, name: 'Test Author', lastFirst: 'Author, Test', myPublicRating: null, myPrivateRating: null, averageRating: 3, ratingCount: 1, reviewCount: 0, myHasPublicReview: false, myHasPrivateNotes: false }])
      expect(payload.series).to.deep.equal([{ id: series.id, myPublicRating: null, myPrivateRating: 5, averageRating: null, ratingCount: 0, reviewCount: 0, myHasPublicReview: false, myHasPrivateNotes: false }])
    })

    it('should include a book the user only rated privately', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { privateRating: 5 })

      const payload = await getLibraryRatings(user)
      expect(payload.items).to.deep.equal([{ id: book.id, myPublicRating: null, myPrivateRating: 5, averageRating: null, ratingCount: 0, reviewCount: 0, myHasPublicReview: false, myHasPrivateNotes: false }])
    })

    it('should count the other users written reviews and say whether the user wrote a review or notes', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { privateRating: 4, privateNotes: 'Mine' })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 2, publicReview: 'Too long' })
      const thirdUser = await Database.userModel.create({ username: 'third', type: 'user', isActive: true, permissions })
      await call(ReviewController.updateForEntity, thirdUser, 'PUT', 'book', book.id, { publicReview: 'No stars from me' })
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { publicRating: 5, publicReview: 'Favourite' })

      const payload = await getLibraryRatings(user)
      expect(payload.items).to.deep.equal([{ id: book.id, myPublicRating: null, myPrivateRating: 4, averageRating: 2, ratingCount: 1, reviewCount: 2, myHasPublicReview: false, myHasPrivateNotes: true }])
      expect(payload.authors[0]).to.include({ reviewCount: 0, myHasPublicReview: true, myHasPrivateNotes: false })
    })

    it('should leave out books that only have another user private rating or notes', async () => {
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { privateRating: 5, privateNotes: 'Secret' })

      const payload = await getLibraryRatings(user)
      expect(payload.items).to.deep.equal([])
    })

    it('should include books the user only wrote notes or a review for, without stars', async () => {
      const { book: notesOnlyBook } = await createBook('Notes Only Book')
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicReview: 'No stars' })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', notesOnlyBook.id, { privateNotes: 'Mine only' })

      const payload = await getLibraryRatings(user)
      expect(payload.items).to.have.deep.members([
        { id: book.id, myPublicRating: null, myPrivateRating: null, averageRating: null, ratingCount: 0, reviewCount: 0, myHasPublicReview: true, myHasPrivateNotes: false },
        { id: notesOnlyBook.id, myPublicRating: null, myPrivateRating: null, averageRating: null, ratingCount: 0, reviewCount: 0, myHasPublicReview: false, myHasPrivateNotes: true }
      ])
    })

    it('should only return ratings from the requested library', async () => {
      const { podcast, podcastLibrary } = await createPodcast('Test Podcast')
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { publicRating: 5 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'podcast', podcast.id, { privateRating: 3 })

      const bookPayload = await getLibraryRatings(user)
      expect(bookPayload.items.map((item) => item.id)).to.deep.equal([book.id])

      const podcastPayload = await getLibraryRatings(user, podcastLibrary)
      expect(podcastPayload.items).to.deep.equal([{ id: podcast.id, myPublicRating: null, myPrivateRating: 3, averageRating: null, ratingCount: 0, reviewCount: 0, myHasPublicReview: false, myHasPrivateNotes: false }])
      expect(podcastPayload.authors).to.deep.equal([])
    })

    it('should leave out books the user is not allowed to see', async () => {
      const { book: explicitBook } = await createBook('Explicit Book')
      await explicitBook.update({ explicit: true })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', explicitBook.id, { publicRating: 5 })
      const restricted = await Database.userModel.create({ username: 'restricted', type: 'user', isActive: true, permissions: { ...permissions, accessExplicitContent: false } })

      expect((await getLibraryRatings(user)).items).to.have.length(2)
      expect((await getLibraryRatings(restricted)).items.map((item) => item.id)).to.deep.equal([book.id])
    })
  })

  describe('removePublic', () => {
    async function removePublic(reqUser, id) {
      const res = fakeRes()
      await ReviewController.removePublic.bind(apiRouter)({ user: reqUser, params: { id } }, res)
      return res
    }

    let admin

    beforeEach(async () => {
      sinon.stub(Logger, 'error')
      admin = await Database.userModel.create({ username: 'admin', type: 'admin', isActive: true, permissions })
    })

    it('should not let a non-admin remove a public review', async () => {
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 2 })
      const review = await Database.reviewModel.findOne()

      const res = await removePublic(user, review.id)
      expect(res.sendStatus.calledWith(403)).to.be.true
      expect(await Database.reviewModel.count()).to.equal(1)
    })

    it('should remove the public part and keep the private part', async () => {
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 1, publicReview: 'Rude words', privateRating: 4, privateNotes: 'Mine' })
      const review = await Database.reviewModel.findOne()

      const res = await removePublic(admin, review.id)
      expect(res.sendStatus.calledWith(200)).to.be.true

      await review.reload()
      expect(review).to.include({ publicRating: null, publicReview: null, privateRating: 4, privateNotes: 'Mine' })
    })

    it('should delete a review that has no private part', async () => {
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicReview: 'Rude words' })
      const review = await Database.reviewModel.findOne()

      const res = await removePublic(admin, review.id)
      expect(res.sendStatus.calledWith(200)).to.be.true
      expect(await Database.reviewModel.count()).to.equal(0)
    })

    it('should return 404 for an unknown review', async () => {
      const res = await removePublic(admin, book.id)
      expect(res.sendStatus.calledWith(404)).to.be.true
    })
  })

  describe('deleteForEntity', () => {
    it('should delete only the user review', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 2 })

      const res = await call(ReviewController.deleteForEntity, user, 'DELETE', 'book', book.id)
      expect(res.sendStatus.calledWith(200)).to.be.true

      const remaining = await Database.reviewModel.findAll()
      expect(remaining.map((r) => r.userId)).to.deep.equal([otherUser.id])
    })
  })

  describe('entityMiddleware', () => {
    it('should return 404 when reviews are disabled', async () => {
      global.ServerSettings.reviewsEnabled = false
      const res = await call(ReviewController.getForEntity, user, 'GET', 'book', book.id)
      expect(res.sendStatus.calledWith(404)).to.be.true
    })

    it('should return 404 for an unknown entity type or entity', async () => {
      expect((await call(ReviewController.getForEntity, user, 'GET', 'narrator', book.id)).sendStatus.calledWith(404)).to.be.true
      expect((await call(ReviewController.getForEntity, user, 'GET', 'book', author.id)).sendStatus.calledWith(404)).to.be.true
    })

    it('should return 404 when the user cannot access the library', async () => {
      const restricted = await Database.userModel.create({ username: 'restricted', type: 'user', isActive: true, permissions: { ...permissions, accessAllLibraries: false, librariesAccessible: [] } })
      for (const [entityType, entityId] of [
        ['book', book.id],
        ['author', author.id],
        ['series', series.id]
      ]) {
        const res = await call(ReviewController.getForEntity, restricted, 'GET', entityType, entityId)
        expect(res.sendStatus.calledWith(404), entityType).to.be.true
      }
    })

    it('should not let guests change reviews', async () => {
      const guest = await Database.userModel.create({ username: 'guest', type: 'guest', isActive: true, permissions })
      const res = await call(ReviewController.updateForEntity, guest, 'PUT', 'book', book.id, { publicRating: 5 })
      expect(res.sendStatus.calledWith(403)).to.be.true
    })
  })

  describe('settings', () => {
    it('should default to prompting on finish and save the user choice', async () => {
      expect(user.toOldJSONForBrowser().reviewPromptOnFinish).to.be.true

      const clientEmitter = sinon.stub(SocketAuthority, 'clientEmitter')
      const res = fakeRes()
      await ReviewController.updateSettings.bind(apiRouter)({ user, body: { promptOnFinish: false } }, res)
      expect(res.json.firstCall.args[0]).to.deep.equal({ promptOnFinish: false })
      expect(clientEmitter.calledWith(user.id, 'user_updated', sinon.match({ reviewPromptOnFinish: false }))).to.be.true

      const reloaded = await Database.userModel.findByPk(user.id)
      expect(reloaded.toOldJSONForBrowser().reviewPromptOnFinish).to.be.false
    })

    it('should reject a non-boolean setting', async () => {
      const res = fakeRes()
      await ReviewController.updateSettings.bind(apiRouter)({ user, body: { promptOnFinish: 'no' } }, res)
      expect(res.status.calledWith(400)).to.be.true
    })
  })

  describe('finished, not rated shelf', () => {
    it('should list finished books without a rating, newest finish first', async () => {
      const { book: book2, libraryItem: libraryItem2 } = await createBook('Second Book')
      const { book: book3 } = await createBook('Third Book')
      await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: book.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date('2026-01-01') })
      await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: book2.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date('2026-02-01') })
      // Rated, so not listed
      await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: book3.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date('2026-03-01') })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book3.id, { privateRating: 3 })

      const shelf = await libraryFilters.getMediaFinishedUnrated(library, user, [], 10)
      expect(shelf.count).to.equal(2)
      expect(shelf.libraryItems.map((li) => li.id)).to.deep.equal([libraryItem2.id, libraryItem.id])
    })

    it('should still list a finished book that only has review text', async () => {
      await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: book.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date() })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { privateNotes: 'Notes but no stars yet' })

      const shelf = await libraryFilters.getMediaFinishedUnrated(library, user, [], 10)
      expect(shelf.libraryItems.map((li) => li.id)).to.deep.equal([libraryItem.id])
    })

    it('should not list or count books rated by another user or not accessible to the user', async () => {
      const { book: explicitBook } = await createBook('Explicit Book')
      await explicitBook.update({ explicit: true })
      const restricted = await Database.userModel.create({ username: 'restricted', type: 'user', isActive: true, permissions: { ...permissions, accessExplicitContent: false } })
      await Database.mediaProgressModel.create({ userId: restricted.id, mediaItemId: book.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date('2026-01-01') })
      await Database.mediaProgressModel.create({ userId: restricted.id, mediaItemId: explicitBook.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date('2026-02-01') })
      // Another user's rating does not count as this user's
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { publicRating: 4 })

      const shelf = await libraryFilters.getMediaFinishedUnrated(library, restricted, [], 10)
      expect(shelf.count).to.equal(1)
      expect(shelf.libraryItems.map((li) => li.id)).to.deep.equal([libraryItem.id])
    })

    it('should be empty when reviews are disabled', async () => {
      await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: book.id, mediaItemType: 'book', isFinished: true, finishedAt: new Date() })
      global.ServerSettings.reviewsEnabled = false

      const shelf = await libraryFilters.getMediaFinishedUnrated(library, user, [], 10)
      expect(shelf.libraryItems).to.have.length(0)
    })
  })

  describe('removal', () => {
    it('should delete the user reviews when the user is deleted', async () => {
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      await user.destroy()
      expect(await Database.reviewModel.count()).to.equal(0)
    })

    it('should delete the reviews of a book when its library item is deleted', async () => {
      sinon.stub(CacheManager, 'purgeCoverCache').resolves()
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, otherUser, 'PUT', 'book', book.id, { privateRating: 2 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { publicRating: 5 })

      await apiRouter.handleDeleteLibraryItem(libraryItem.id, [book.id], library.id)

      const remaining = await Database.reviewModel.findAll()
      expect(remaining.map((r) => r.entityType)).to.deep.equal(['author'])
    })

    it('should remove reviews of books, authors and series that no longer exist', async () => {
      const { book: keptBook } = await createBook('Kept Book', { authorName: 'Kept Author' })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', keptBook.id, { publicRating: 3 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'book', book.id, { publicRating: 4 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'author', author.id, { publicRating: 5 })
      await call(ReviewController.updateForEntity, user, 'PUT', 'series', series.id, { publicRating: 2 })

      await libraryItem.destroy()
      await book.destroy()
      await author.destroy()
      await series.destroy()

      expect(await Database.reviewModel.removeOrphaned()).to.equal(3)
      const remaining = await Database.reviewModel.findAll()
      expect(remaining.map((r) => r.entityId)).to.deep.equal([keptBook.id])
    })
  })
})

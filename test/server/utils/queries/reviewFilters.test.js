const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../../server/Database')
const ApiRouter = require('../../../../server/routers/ApiRouter')
const LibraryController = require('../../../../server/controllers/LibraryController')
const libraryFilters = require('../../../../server/utils/queries/libraryFilters')
const seriesFilters = require('../../../../server/utils/queries/seriesFilters')
const ApiCacheManager = require('../../../../server/managers/ApiCacheManager')
const Auth = require('../../../../server/Auth')
const Logger = require('../../../../server/Logger')

describe('reviewFilters', () => {
  let library
  let libraryFolder
  let user
  let otherUser

  const permissions = { accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true, update: true, delete: true }
  const encode = (value) => encodeURIComponent(Buffer.from(value).toString('base64'))

  /**
   * @param {string} title
   * @param {{ mine?: object, other?: object, seriesName?: string, authorName?: string }} [options] mine and other are review fields
   */
  async function createBook(title, { mine, other, seriesName, authorName = 'Shared Author' } = {}) {
    const book = await Database.bookModel.create({ title, explicit: false, audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
    await Database.libraryItemModel.create({ title, titleIgnorePrefix: title, libraryFiles: [], mediaId: book.id, mediaType: 'book', libraryId: library.id, libraryFolderId: libraryFolder.id })
    const [author] = await Database.authorModel.findOrCreate({ where: { name: authorName, libraryId: library.id } })
    await Database.bookAuthorModel.create({ bookId: book.id, authorId: author.id })
    if (seriesName) {
      const [series] = await Database.seriesModel.findOrCreate({ where: { name: seriesName, libraryId: library.id } })
      await Database.bookSeriesModel.create({ bookId: book.id, seriesId: series.id, sequence: '1' })
    }
    await rate('book', book.id, mine, other)
    return book
  }

  async function rate(entityType, entityId, mine, other) {
    if (mine) await Database.reviewModel.create({ userId: user.id, entityType, entityId, ...mine })
    if (other) await Database.reviewModel.create({ userId: otherUser.id, entityType, entityId, ...other })
  }

  async function getTitles(reqUser, { sortBy = 'media.metadata.title', sortDesc = false, filterBy, collapseseries = false, mediaType = 'book', libraryId = library.id } = {}) {
    const { libraryItems, count } = await libraryFilters.getFilteredLibraryItems(libraryId, reqUser, { sortBy, sortDesc, filterBy, collapseseries, mediaType, include: [], limit: 50, offset: 0 })
    expect(count).to.equal(libraryItems.length)
    return libraryItems.map((libraryItem) => libraryItem.media.title)
  }

  beforeEach(async () => {
    global.ServerSettings = { reviewsEnabled: true, sortingIgnorePrefix: false }
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'debug')

    library = await Database.libraryModel.create({ name: 'Test Library', mediaType: 'book', settings: {} })
    libraryFolder = await Database.libraryFolderModel.create({ path: '/test', libraryId: library.id })
    user = await Database.userModel.create({ username: 'reader', type: 'user', isActive: true, permissions })
    otherUser = await Database.userModel.create({ username: 'other', type: 'user', isActive: true, permissions })
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  describe('books', () => {
    beforeEach(async () => {
      // Each of the three ratings puts these in a different order
      await createBook('A', { mine: { privateRating: 2, publicRating: 5 }, other: { publicRating: 1 } })
      await createBook('B', { mine: { privateRating: 5 }, other: { publicRating: 4, privateRating: 1 } })
      await createBook('C', { mine: { publicRating: 3 }, other: { privateRating: 5 } })
      await createBook('D')
    })

    it('should sort by the private rating with unrated books last in both directions', async () => {
      expect(await getTitles(user, { sortBy: 'privateRating', sortDesc: true })).to.deep.equal(['B', 'A', 'D', 'C'])
      expect(await getTitles(user, { sortBy: 'privateRating', sortDesc: false })).to.deep.equal(['A', 'B', 'C', 'D'])
    })

    it('should sort by the public rating on its own', async () => {
      expect(await getTitles(user, { sortBy: 'publicRating', sortDesc: true })).to.deep.equal(['A', 'C', 'D', 'B'])
    })

    it('should sort by the average of the other users public ratings', async () => {
      // Without the public rating of the user asking. A: 1, B: 4, C: none, D: none
      expect(await getTitles(user, { sortBy: 'averageRating', sortDesc: true })).to.deep.equal(['B', 'A', 'D', 'C'])
      // A: 5, B: none, C: 3, D: none
      expect(await getTitles(otherUser, { sortBy: 'averageRating', sortDesc: true })).to.deep.equal(['A', 'C', 'D', 'B'])
    })

    it('should sort by the ratings of the user asking, never by another user private rating', async () => {
      expect(await getTitles(otherUser, { sortBy: 'privateRating', sortDesc: true })).to.deep.equal(['C', 'B', 'D', 'A'])
    })

    it('should filter by a private or public rating exactly', async () => {
      expect(await getTitles(user, { filterBy: `privateRating.${encode('5')}` })).to.deep.equal(['B'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('5')}` })).to.deep.equal(['A'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('4')}` })).to.deep.equal([])
    })

    it('should filter by books without a private or without a public rating separately', async () => {
      expect(await getTitles(user, { filterBy: `privateRating.${encode('none')}` })).to.deep.equal(['C', 'D'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('none')}` })).to.deep.equal(['B', 'D'])
    })

    it('should filter by a private or public rating and up', async () => {
      expect(await getTitles(user, { filterBy: `privateRating.${encode('2+')}` })).to.deep.equal(['A', 'B'])
      expect(await getTitles(user, { filterBy: `privateRating.${encode('4+')}` })).to.deep.equal(['B'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('3+')}` })).to.deep.equal(['A', 'C'])
    })

    it('should filter by a private or public rating and under, leaving out unrated books', async () => {
      expect(await getTitles(user, { filterBy: `privateRating.${encode('2-')}` })).to.deep.equal(['A'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('3-')}` })).to.deep.equal(['C'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('2-')}` })).to.deep.equal([])
    })

    it('should filter by an average rating and up or and under', async () => {
      expect(await getTitles(user, { filterBy: `averageRating.${encode('1+')}` })).to.deep.equal(['A', 'B'])
      expect(await getTitles(user, { filterBy: `averageRating.${encode('4+')}` })).to.deep.equal(['B'])
      expect(await getTitles(user, { filterBy: `averageRating.${encode('3-')}` })).to.deep.equal(['A'])
      // C only has the public rating of the user asking
      expect(await getTitles(user, { filterBy: `averageRating.${encode('none')}` })).to.deep.equal(['C', 'D'])
    })

    it('should filter by finished books without that rating', async () => {
      const books = await Database.bookModel.findAll()
      for (const book of books.filter((b) => ['B', 'C'].includes(b.title))) {
        await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: book.id, mediaItemType: 'book', isFinished: true })
      }

      expect(await getTitles(user, { filterBy: `privateRating.${encode('finished-none')}` })).to.deep.equal(['C'])
      expect(await getTitles(user, { filterBy: `publicRating.${encode('finished-none')}` })).to.deep.equal(['B'])
    })

    it('should combine a rating filter with a rating sort', async () => {
      expect(await getTitles(user, { filterBy: `averageRating.${encode('1+')}`, sortBy: 'privateRating', sortDesc: true })).to.deep.equal(['B', 'A'])
    })

    it('should collapse the matching books of a series when series are collapsed', async () => {
      await createBook('E', { mine: { privateRating: 4 }, seriesName: 'Saga' })
      await createBook('F', { mine: { privateRating: 4 }, seriesName: 'Saga' })
      await createBook('G', { mine: { privateRating: 1 }, seriesName: 'Saga' })
      await createBook('H', { mine: { privateRating: 4 } })

      const options = { sortBy: 'media.metadata.title', sortDesc: false, collapseseries: true, mediaType: 'book', include: [], limit: 50, offset: 0 }
      const { libraryItems, count } = await libraryFilters.getFilteredLibraryItems(library.id, user, { ...options, filterBy: `privateRating.${encode('4')}` })

      expect(count).to.equal(2)
      expect(libraryItems.map((libraryItem) => libraryItem.collapsedSeries?.name ?? libraryItem.media.title)).to.deep.equal(['H', 'Saga'])
      expect(libraryItems[1].collapsedSeries.libraryItemIds).to.have.length(2)
      expect(libraryItems[1].collapsedSeries.numBooks).to.equal(3)

      // Every kind of rating filter runs with series collapsed
      const getNames = async (filterBy) => {
        const result = await libraryFilters.getFilteredLibraryItems(library.id, user, { ...options, filterBy })
        return result.libraryItems.map((libraryItem) => libraryItem.collapsedSeries?.name ?? libraryItem.media.title)
      }
      expect(await getNames(`privateRating.${encode('2-')}`)).to.deep.equal(['A', 'Saga'])
      expect(await getNames(`publicRating.${encode('none')}`)).to.deep.equal(['B', 'D', 'H', 'Saga'])
      expect(await getNames(`averageRating.${encode('4+')}`)).to.deep.equal(['B'])
      const finished = await Database.bookModel.findOne({ where: { title: 'G' } })
      await Database.mediaProgressModel.create({ userId: user.id, mediaItemId: finished.id, mediaItemType: 'book', isFinished: true })
      expect(await getNames(`publicRating.${encode('finished-none')}`)).to.deep.equal(['Saga'])

      // A, B, C, D, H and one card for the series
      expect(await getTitles(user, { sortBy: 'privateRating', sortDesc: true, collapseseries: true })).to.have.length(6)
    })

    it('should ignore a filter value that is not a rating', async () => {
      expect(await getTitles(user, { filterBy: `privateRating.${encode('6')}` })).to.have.length(4)
      expect(await getTitles(user, { filterBy: `privateRating.${encode('4-5')}` })).to.have.length(4)
    })

    it('should ignore rating sorts and filters when reviews are disabled', async () => {
      global.ServerSettings.reviewsEnabled = false

      expect(await getTitles(user, { sortBy: 'privateRating', sortDesc: true })).to.have.length(4)
      expect(await getTitles(user, { filterBy: `privateRating.${encode('5')}` })).to.have.length(4)
    })
  })

  describe('podcasts', () => {
    let podcastLibrary

    beforeEach(async () => {
      podcastLibrary = await Database.libraryModel.create({ name: 'Podcast Library', mediaType: 'podcast', settings: {} })
      const podcastFolder = await Database.libraryFolderModel.create({ path: '/podcasts', libraryId: podcastLibrary.id })
      // Mine, then the other user's
      const ratings = { A: [{ privateRating: 3 }, { publicRating: 4 }], B: [{ privateRating: 5, publicRating: 2 }], C: [] }
      for (const [title, [mine, other]] of Object.entries(ratings)) {
        const podcast = await Database.podcastModel.create({ title, explicit: false, tags: [], genres: [] })
        await Database.libraryItemModel.create({ title, titleIgnorePrefix: title, libraryFiles: [], mediaId: podcast.id, mediaType: 'podcast', libraryId: podcastLibrary.id, libraryFolderId: podcastFolder.id })
        await rate('podcast', podcast.id, mine, other)
      }
    })

    it('should sort and filter podcasts by rating', async () => {
      const options = { mediaType: 'podcast', libraryId: podcastLibrary.id }
      expect(await getTitles(user, { ...options, sortBy: 'privateRating', sortDesc: true })).to.deep.equal(['B', 'A', 'C'])
      expect(await getTitles(user, { ...options, sortBy: 'averageRating', sortDesc: true })).to.deep.equal(['A', 'C', 'B'])
      expect(await getTitles(user, { ...options, filterBy: `privateRating.${encode('3')}` })).to.deep.equal(['A'])
      expect(await getTitles(user, { ...options, filterBy: `publicRating.${encode('none')}` })).to.deep.equal(['A', 'C'])
    })
  })

  describe('series and authors', () => {
    beforeEach(async () => {
      await createBook('A', { seriesName: 'Series A', authorName: 'Author A' })
      await createBook('B', { seriesName: 'Series B', authorName: 'Author B' })
      await createBook('C', { seriesName: 'Series C', authorName: 'Author C' })

      const idsByName = {}
      for (const row of [...(await Database.seriesModel.findAll()), ...(await Database.authorModel.findAll())]) idsByName[row.name] = row.id
      await rate('series', idsByName['Series A'], { privateRating: 1 }, { publicRating: 5 })
      await rate('series', idsByName['Series B'], { privateRating: 4, publicRating: 2 })
      await rate('author', idsByName['Author A'], { publicRating: 3 })
      await rate('author', idsByName['Author C'], { privateRating: 5 }, { publicRating: 4 })
    })

    async function getSeriesNames(filterBy, sortBy, sortDesc) {
      const { series, count } = await seriesFilters.getFilteredSeries(library, user, filterBy, sortBy, sortDesc, [], 50, 0)
      expect(count).to.equal(series.length)
      return series.map((s) => s.name)
    }

    async function getAuthorNames(query) {
      const apiRouter = new ApiRouter({ auth: new Auth(), apiCacheManager: new ApiCacheManager() })
      const res = { json: sinon.spy() }
      await LibraryController.getAuthors.bind(apiRouter)({ query, user, library }, res)
      const payload = res.json.firstCall.args[0]
      return (payload.results || payload.authors).map((author) => author.name)
    }

    it('should sort series by their own rating', async () => {
      expect(await getSeriesNames(null, 'privateRating', true)).to.deep.equal(['Series B', 'Series A', 'Series C'])
      expect(await getSeriesNames(null, 'publicRating', true)).to.deep.equal(['Series B', 'Series C', 'Series A'])
      expect(await getSeriesNames(null, 'averageRating', true)).to.deep.equal(['Series A', 'Series C', 'Series B'])
    })

    it('should filter series by their own rating', async () => {
      expect(await getSeriesNames(`privateRating.${encode('4')}`, 'name', false)).to.deep.equal(['Series B'])
      expect(await getSeriesNames(`publicRating.${encode('none')}`, 'name', false)).to.deep.equal(['Series A', 'Series C'])
      expect(await getSeriesNames(`averageRating.${encode('3+')}`, 'name', false)).to.deep.equal(['Series A'])
    })

    it('should sort authors by their own rating', async () => {
      expect(await getAuthorNames({ sort: 'privateRating', desc: '1' })).to.deep.equal(['Author C', 'Author B', 'Author A'])
      expect(await getAuthorNames({ sort: 'averageRating', desc: '1' })).to.deep.equal(['Author C', 'Author B', 'Author A'])
    })

    it('should sort a page of authors by their own rating', async () => {
      expect(await getAuthorNames({ sort: 'publicRating', desc: '0', limit: '2', page: '0' })).to.deep.equal(['Author A', 'Author B'])
    })
  })
})

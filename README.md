# Test data for ratings and reviews

`seed.py` builds a made-up Audiobookshelf library for trying out the ratings and reviews feature on a
local dev server: 128 books, about 60 authors, 6 podcasts, 13 users and about 660 reviews.

This branch holds only the generator. It is not part of the feature and is never merged into it.

## What you get

- Books, authors, series and podcasts with believable invented names. About one name in ten is awkward
  on purpose (brackets, a comma inside a name, "Jr.", a single name, initials, accents, a very long one).
- Every combination of "my review" (nothing, public stars, private stars, both, text only, notes only,
  and so on) and "other users' reviews" (nobody, one rating, three reviews, private only, ten reviewers),
  once on a book, once on an author and once on a series. Each item says what it holds in its description
  as a "Test note", and `test-library.txt` in the data folder lists them all.
- One heavily reviewed series, books with several authors and several series, an explicit book, a tagged
  book, very long and non-Latin titles, books nobody has rated, collections and playlists.
- Two real series by Jamie McFarlane (Junkyard Pirate and Spaceship Mechanic), which the script asks the
  server to Match, so they arrive with real covers and details. They get star ratings only.
- Users: `root` (admin), `other`, nine reviewers `alice` to `ines`, `guest1` (guest) and `restricted`
  (no explicit or "adult" tagged books). They all share the password in `PASSWORD` at the top of `seed.py`.

## Running it

You need Python 3, and the Pillow package if you want pictures (`pip install pillow`).

1. Check this branch out into a folder beside your server checkout, for example with
   `git worktree add ../test-data test-data` from the server repo.
2. Point the dev server at an empty data folder. In the server's `dev.js`:
   `ConfigPath: '<folder>/dev-data/config'` and `MetadataPath: '<folder>/dev-data/metadata'`,
   where `<folder>` is the one that holds this checkout. Run the server and the client from their
   ratings branches.
3. With the dev server running: `python3 seed.py`

It is safe to run again; it only adds what is missing. To start over, stop the server and run
`python3 seed.py --reset`, start the server, then run `python3 seed.py`.

Settings, as environment variables:

- `ABS_URL`: where the server is. Default `http://localhost:3333/audiobookshelf`.
- `ABS_TEST_DATA`: the data folder. Default `dev-data` beside this folder.

## Pictures

About a quarter of the invented books, authors and podcasts get a picture: a photo with the title laid
over it for a cover, and the face of a person who does not exist for an author. On the first run they are
fetched from picsum.photos and thispersondoesnotexist.com into `pictures/` and reused after that. Delete
that folder to fetch new ones. If a site cannot be reached, a plain drawn picture is used instead.

The pictures are not kept in git.

## Things to know

- Matching the real books needs the internet and is skipped with a message if it fails.
- The server only accepts an author picture from a web address, so the script writes those files and
  their database entries directly.
- The server shrinks pictures with ffmpeg and needs a build that can write WebP. A normal install fetches
  its own. If you point `dev.js` at your own ffmpeg and no picture shows, that is the likely cause.

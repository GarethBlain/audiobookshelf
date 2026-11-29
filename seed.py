#!/usr/bin/env python3
"""Build a test library for a local Audiobookshelf dev server, for trying out ratings and reviews.

    python3 seed.py           add anything missing (safe to re-run)
    python3 seed.py --reset   delete the test library first; the dev server must be stopped

The dev server must be running for a normal run. On an empty data folder this creates the root user
and the libraries as well. Every test user has the same fixed password, PASSWORD below, and it never
changes: a run also puts back any user whose password differs. dev-credentials.txt in the data folder
lists the logins.

Names look real but are invented, apart from two real series by Jamie McFarlane that the script asks
the server to Match, so those arrive with real covers and details (needs the internet; skipped if it
fails). What ratings each book, author, series and podcast was given is not in its name: it is in its
description as a "Test note" and listed in test-library.txt in the data folder.

About a quarter of the invented books, authors and podcasts get a picture (needs the Pillow package):
a photo with the title laid over it for a cover, and a face of a person who does not exist for an
author. They are fetched on the first run from picsum.photos and thispersondoesnotexist.com into
pictures/ beside this script and reused after that; delete that folder to fetch new ones. Where a
picture cannot be fetched a plain drawn one is used.

The data folder is dev-data/ beside this folder, or ABS_TEST_DATA. The server is expected at
http://localhost:3333/audiobookshelf, or ABS_URL. See README.md.
"""
import io, json, os, random, shutil, sqlite3, sys, time, urllib.error, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
# The test library is kept beside this folder unless ABS_TEST_DATA says where
DEV = os.environ.get('ABS_TEST_DATA') or f'{os.path.dirname(HERE)}/dev-data'
BOOKS = f'{DEV}/books'
PODCASTS = f'{DEV}/podcasts'
DB = f'{DEV}/config/absdatabase.sqlite'
CREDS = f'{DEV}/dev-credentials.txt'
BASE = os.environ.get('ABS_URL', 'http://localhost:3333/audiobookshelf').rstrip('/')
AUDIO = f'{HERE}/audio.mp3'
# Photos fetched once and reused. Not kept in git: they are other people's pictures.
PICTURES = f'{HERE}/pictures'
# Chosen by Gaz for every user on this local test server. Do not change it.
PASSWORD = 'concur-face-PASHA-refined-florence'


def server_up():
    try:
        with urllib.request.urlopen(f'{BASE}/status', timeout=3) as res:
            return json.loads(res.read())
    except (urllib.error.URLError, OSError, ValueError):
        return None


if '--reset' in sys.argv:
    if server_up():
        sys.exit('Stop the dev server first, then run --reset again.')
    for name in ['config', 'metadata', 'books', 'podcasts', 'dev-credentials.txt', 'test-library.txt', 'pictures-version.txt']:
        path = f'{DEV}/{name}'
        if os.path.isdir(path):
            shutil.rmtree(path)
        elif os.path.exists(path):
            os.remove(path)
    sys.exit('dev-data cleared. Start the dev server, then run this script without --reset.')

status = server_up()
if not status:
    sys.exit('The dev server is not running. Start the "abs-dev" preview server first.')

# ---------- combos ----------
MINE = [
    ('nothing', {}),
    ('public stars', {'publicRating': 4}),
    ('private stars', {'privateRating': 2}),
    ('both stars', {'publicRating': 5, 'privateRating': 3}),
    ('public text only', {'publicReview': 'No stars from me yet, but I wanted to write this down while it was fresh.'}),
    ('private notes only', {'privateNotes': 'Note to self: come back to this one. No stars yet.'}),
    ('public stars + text', {'publicRating': 3, 'publicReview': 'Solid middle of the road. Good narrator, forgettable plot.'}),
    ('private stars + notes', {'privateRating': 5, 'privateNotes': 'Secretly love this. Do not tell the book club.'}),
    ('everything', {'publicRating': 4, 'publicReview': 'Really enjoyed this one and would recommend it.', 'privateRating': 1, 'privateNotes': 'Honestly? Only said nice things because Sam lent it to me.'}),
]
OTHERS = ['nobody', '1 rating', '3 reviews', 'private only', '10 reviewers']
REVIEWERS = ['alice', 'ben', 'chloe', 'dev', 'erin', 'finn', 'gita', 'hugo', 'ines']
SENTENCES = [
    'The narrator carries the whole thing and never drops a voice.',
    'It takes a few chapters to get going, but it is worth staying with.',
    'I listened to most of it on one long drive and did not notice the hours.',
    'The middle third sags and could have lost an hour without anyone missing it.',
    'The ending ties off threads I had forgotten were even open.',
    'Not my usual genre, but a friend insisted and they were right.',
    'The side characters are far more interesting than the lead.',
    'I had to rewind twice to follow who was who, which is my only complaint.',
    'Great for commuting: short chapters and a clear recap at each start.',
    'I would listen again, which is the best thing I can say about any book.',
]


def text(seed, n):
    return ' '.join(SENTENCES[(seed + i * 3) % len(SENTENCES)] for i in range(n))


def others_reviews(kind, seed):
    """-> list of (username, body) for the 'others' part of a combo"""
    if kind == 'nobody':
        return []
    if kind == '1 rating':
        return [('alice', {'publicRating': 4})]
    if kind == '3 reviews':
        return [
            ('alice', {'publicRating': 5, 'publicReview': text(seed, 2)}),
            ('ben', {'publicRating': 2, 'publicReview': text(seed + 1, 3)}),
            ('chloe', {'publicReview': 'No stars, just words: ' + text(seed + 2, 1)}),
        ]
    if kind == 'private only':
        return [('dev', {'privateRating': 3, 'privateNotes': 'Only dev can see this note.'})]
    out = []
    for i, name in enumerate(REVIEWERS + ['other']):
        body = {'publicRating': 1 + (seed + i) % 5}
        if i % 3 != 2:
            body['publicReview'] = text(seed + i, 1 + (i * 2) % 7)
        if i % 4 == 0:
            body['privateRating'] = 1 + (seed + i + 2) % 5
        out.append((name, body))
    return out


def combo(i):
    return MINE[i // len(OTHERS)], OTHERS[i % len(OTHERS)]


N = len(MINE) * len(OTHERS)  # 45

# ---------- names ----------
# Invented on purpose: real names could be matched to real book data by the server's lookup.
rng = random.Random(20261129)
FIRST = ['Marianne', 'Tobias', 'Ines', 'Callum', 'Priya', 'Henrik', 'Odette', 'Samuel', 'Leila', 'Declan', 'Wren', 'Mateo', 'Agnes', 'Kofi', 'Rosalind', 'Jasper',
         'Noor', 'Felix', 'Greta', 'Emeka', 'Sylvie', 'Arlo', 'Beatrix', 'Idris', 'Maeve', 'Lucian', 'Tamsin', 'Rafael', 'Elspeth', 'Dmitri']
LAST = ['Holt', 'Ashdown', 'Reyes', 'Fairweather', 'Okonkwo', 'Lindgren', 'Marlowe', 'Castellan', 'Whitlock', 'Nakamura', 'Thorne', 'Vasquez', 'Pemberton', 'Adler',
        'Kavanagh', 'Sorensen', 'Draycott', 'Mbeki', 'Hargreave', 'Bellweather', 'Quill', 'Rowntree', 'Estrada', 'Winterbourne', 'Calder', 'Novak', 'Abernathy', 'Laurent']
ADJ = ['Salt', 'Quiet', 'Last', 'Hollow', 'Winter', 'Glass', 'Paper', 'Silver', 'Burning', 'Northern', 'Borrowed', 'Drowned', 'Distant', 'Second', 'Crooked', 'Lantern',
       'Amber', 'Iron', 'Forgotten', 'Midnight', 'Painted', 'Wandering', 'Bitter', 'Seventh', 'Unfinished', 'Copper']
NOUN = ['Road', 'Tide', 'Orchard', 'Signal', 'Harbour', 'Garden', 'Archive', 'Lighthouse', 'River', 'Station', 'Ledger', 'Compass', 'Meridian', 'Atlas', 'Kingdom', 'Letter',
        'Engine', 'Cartographer', 'Winter', 'Ferry', 'Almanac', 'Summit', 'Chorus', 'Inheritance', 'Voyage', 'Observatory', 'Bridge', 'Season', 'Witness', 'Clockmaker']
SERIES_END = ['Cycle', 'Chronicles', 'Files', 'Trilogy', 'Sequence', 'Saga', 'Quartet', 'Archive', 'Letters', 'Mysteries']
BLURB_OPEN = ['When a letter arrives thirty years late,', 'On the last ferry of the season,', 'After the lights go out across the valley,', 'With one week left on the lease,',
              'The morning the river changes course,', 'Halfway through a job nobody else wanted,', 'In a town that has stopped keeping its own records,', 'On the night shift at a failing observatory,']
BLURB_WHO = ['a retired surveyor', 'two estranged sisters', 'an apprentice clockmaker', 'the town archivist', 'a night-ferry pilot', 'a disgraced cartographer', 'a radio operator', 'the newest lodger']
BLURB_DOES = ['must decide what is worth carrying home.', 'finds that the map and the land no longer agree.', 'starts keeping a list of everything that goes missing.',
              'agrees to one last favour and regrets it by noon.', 'learns why nobody here talks about the winter before last.', 'follows a signal that should not exist.']

BLURB_CLOSE = ['A slow-burning story about what a place remembers.', 'Told over a single winter, in letters, ledgers and one unreliable diary.', 'The first of the stories set along this coast.',
               'A mystery where the weather is a suspect.', 'For anyone who has ever gone back for something and found it changed.']

used_names = set()


def unique(make):
    while True:
        name = make()
        if name not in used_names:
            used_names.add(name)
            return name


def person():
    return unique(lambda: f'{rng.choice(FIRST)} {rng.choice(LAST)}')


def with_article(words):
    return f"{'An' if words[0] in 'AEIOU' else 'A'} {words}"


def title():
    patterns = [lambda: f'The {rng.choice(ADJ)} {rng.choice(NOUN)}', lambda: f'{rng.choice(NOUN)} of the {rng.choice(ADJ)} {rng.choice(NOUN)}', lambda: with_article(f'{rng.choice(ADJ)} {rng.choice(NOUN)}'),
                lambda: f'The {rng.choice(NOUN)} and the {rng.choice(NOUN)}', lambda: f'{rng.choice(ADJ)} {rng.choice(NOUN)}']
    return unique(lambda: rng.choice(patterns)())


def series():
    return unique(lambda: rng.choice([f'{rng.choice(ADJ)} {rng.choice(NOUN)} {rng.choice(SERIES_END)}', f'The {rng.choice(LAST)} {rng.choice(SERIES_END)}', f'{rng.choice(NOUN)} {rng.choice(SERIES_END)}']))


def blurb(seed):
    return f'{BLURB_OPEN[seed % len(BLURB_OPEN)]} {BLURB_WHO[(seed * 3) % len(BLURB_WHO)]} {BLURB_DOES[(seed * 5) % len(BLURB_DOES)]} {BLURB_CLOSE[(seed * 7) % len(BLURB_CLOSE)]}'


def note(what):
    return f'<p><em>Test note: {what}</em></p>'


def combo_note(i):
    (m, _), o = combo(i)
    return f'my review: {m}; other users: {o}'


# Awkward real-world shapes, kept on purpose: they are what finds bugs in sorting, matching and layout
AWKWARD_AUTHORS = {4: 'Jo Lindqvist (Editor)', 11: 'Okafor, Ngozi', 17: 'Alan Pike Jr.', 23: 'Voss', 29: 'R. K. Almeida', 34: 'Zoë Müller-Šimić', 40: "Siobhán O'Hara"}
AWKWARD_SERIES = {6: 'Ember Cycle (Remastered)', 14: 'Wolves, Wine and Weather', 27: 'Q', 38: "The Clockmaker's Daughter's Apprentice's Notebooks"}
AWKWARD_TITLES = {9: 'What We Lost, What We Kept', 21: 'Untitled (Working Draft)', 33: '1984½: A Footnote', 41: "Don't"}
matrix_author = [AWKWARD_AUTHORS.get(i) or person() for i in range(N)]
matrix_series = [AWKWARD_SERIES.get(i) or series() for i in range(N)]
used_names.update(matrix_author + matrix_series)
PROLIFIC, SECOND, BUSY, UNRATED = 'Edith Calloway', 'Tomas Reyes-Whitlock', 'Deirdre Vance', 'Gus Thornbury'
HANA, IVO, JO, KIT = 'Hana Kobayashi', 'Ivo Marek', 'Jo Sandoval', 'Kit Adeyemi'
LONG_SERIES = 'Calloway Casebook'

# ---------- library content ----------
books = []  # (folder, metadata)
notes = []  # (kind, name, what it holds) for test-library.txt


def book(folder, book_title, authors, series=None, **extra):
    meta = {'title': book_title, 'authors': authors, 'series': series or [], 'genres': ['Test Data'], 'publishedYear': str(1990 + len(books) % 35)}
    meta.update(extra)
    books.append((folder, meta))


PROGRESS = ['finished', 'in progress', 'not started']
for i in range(N):
    name = AWKWARD_TITLES.get(i) or title()
    holds = f'{combo_note(i)}; listening: {PROGRESS[i % 3]}'
    book(f'seed-book-{i + 1:02d}', name, [PROLIFIC], [f'{LONG_SERIES} #{i + 1}'], description=f'<p>{blurb(i)}</p>{note(holds)}')
    notes.append(('Book', name, holds))

for i in range(N):
    j = (i * 7 + 3) % N  # a different combination for the series than for the author
    book(f'seed-pair-{i + 1:02d}', title(), [matrix_author[i]], [f'{matrix_series[j]} #1'], description=f'<p>{blurb(i + 50)}</p>{note("its author and its series each hold one rating combination; see their pages.")}')
    notes.append(('Author', matrix_author[i], combo_note(i)))
    notes.append(('Series', matrix_series[i], combo_note(i)))
for j in range(0, N, 5):
    book(f'seed-pair-extra-{j + 1:02d}', title(), [SECOND], [f'{matrix_series[j]} #2'], description=f'<p>{blurb(j + 100)}</p>')

for n, name in enumerate(['The Harbour at Dawn', 'Low Tide', 'Storm Glass', 'The Last Ferry'], 1):
    book(f'seed-harbour-{n}', name, [BUSY], [f'Harbour Lights #{n}'], description='<p>' + text(n, 12) + '</p><p>' + text(n + 4, 10) + '</p>' + note('everyone has reviewed this, at length.'))
book('seed-anthology', 'Many Hands: An Anthology', [HANA, IVO, JO, KIT], ['Shared Worlds #1', 'Harbour Lights #4.5'], description=f'<p>{blurb(7)}</p>{note("four authors, two series.")}')
book('seed-coauthored', 'Two Pens', [HANA, IVO], ['Shared Worlds #2'], description=f'<p>{blurb(8)}</p>')
book('seed-explicit', 'After Hours', [JO], explicit=True, tags=['adult'], description=f'<p>{blurb(9)}</p>{note("explicit and tagged adult; the restricted user must never see it.")}')
book('seed-tagged', 'Tagged But Tame', [JO], tags=['adult'], description=f'<p>{blurb(10)}</p>{note("tagged adult, not explicit.")}')
book('seed-long-title', 'The Extraordinarily, Improbably, Almost Unreasonably Long Title of a Book That Simply Refuses to Fit on One Line of Any Screen You Own, Volume One',
     ['Bartholomew Featherstonehaugh-Cholmondeley III'], ['A Series Whose Name Also Goes On Rather Longer Than Anyone Asked For #1'])
book('seed-unicode', 'Søren & the Café at the End of the Fjörd — “Größe”', ['Zoë Ünïcode-Näme', '村上 春樹'], ['Ñandú Çhronicles #1'])
for n in range(1, 4):
    book(f'seed-unrated-{n}', title(), [UNRATED], [f'Quiet Shelf #{n}'], description=f'<p>{blurb(n + 20)}</p>{note("nobody has rated this.")}')
book('seed-no-series', title(), [UNRATED], description=f'<p>{blurb(30)}</p>{note("no series, nobody has rated this.")}')

# Real books, so the server's Match and a later import have something real to find. Only the names are set here.
REAL_AUTHOR = 'Jamie McFarlane'
REAL_SERIES = {
    'Junkyard Pirate': ['Junkyard Pirate', 'Old Dogs, Older Tricks', 'Junkyard Spaceship', 'Junkyard Veterans', 'Junkyard Raiders', 'Junkyard Ghost Ship', 'Junkyard Commandos', 'Junkyard Mercenary',
                        'Junkyard Saboteur'],
    'Spaceship Mechanic': ['Boltguns and Duct Tape', 'Jump Drives and Coffee Stains', 'Ray Guns and Late Fees'],
}
real_folders = []
for series_name, titles in REAL_SERIES.items():
    for n, name in enumerate(titles, 1):
        folder = f'seed-real-{series_name.split()[0].lower()}-{n}'
        book(folder, name, [REAL_AUTHOR], [f'{series_name} #{n}'], genres=['Science Fiction'])
        real_folders.append(folder)

FOLDER_BOOKS = ['Ann Wren/Sky Saga/Vol 1 - First Tale', 'Ann Wren/Sky Saga/Vol 2 - Second Tale', 'Bo Hale/Lone Book']
title_of = {folder: meta['title'] for folder, meta in books}


# ---------- pictures ----------
try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    Image = None
    print('Pillow is not installed, so no pictures are drawn (pip install pillow)')
PALETTES = [('#1f3a5f', '#f2a65a'), ('#2d4739', '#e9c46a'), ('#5c2a4d', '#f4d8cd'), ('#283044', '#78a1bb'), ('#7a3b2e', '#f6e7cb'), ('#12355b', '#d72638'), ('#3d405b', '#f2cc8f'), ('#264653', '#e76f51')]
SKIN = ['#f1c9a5', '#e0ac69', '#c68642', '#8d5524', '#ffdbac']
HAIR = ['#2c1b12', '#5a3825', '#b55239', '#d6c4a0', '#1b1b1f', '#8a8a8a']


def font(size, bold=False):
    for path in ['/System/Library/Fonts/Supplemental/Georgia Bold.ttf' if bold else '/System/Library/Fonts/Supplemental/Georgia.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf']:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def wrap(draw, words, use_font, width):
    lines, line = [], ''
    for word in words.split():
        trial = f'{line} {word}'.strip()
        if draw.textlength(trial, font=use_font) <= width or not line:
            line = trial
        else:
            lines.append(line)
            line = word
    return lines + [line]


fetch_failed = set()


def fetched(kind, index, url, size):
    """A picture from the web, kept in pictures/ at `size` pixels square and reused. None when it cannot be fetched."""
    path = f'{PICTURES}/{kind}/{kind}-{index:03d}.jpg'
    if os.path.exists(path):
        return path
    if kind in fetch_failed:
        return None
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'abs-test-data-seed'})
        with urllib.request.urlopen(req, timeout=30) as res:
            data = res.read()
        Image.open(io.BytesIO(data)).convert('RGB').resize((size, size)).save(path, quality=90)
        time.sleep(1)
        return path
    except Exception as e:
        fetch_failed.add(kind)
        print(f'  no {kind} pictures from the web ({e}); drawing them instead')
        return None


def draw_cover(path, cover_title, author, seed):
    """A photo with the title and author laid over it, or a plain drawn cover when there is no photo"""
    photo = fetched('photo', seed, f'https://picsum.photos/seed/abs-test-{seed}/600/600.jpg', 600)
    if photo:
        image = Image.open(photo).convert('RGB').resize((600, 600))
        shade = Image.new('RGB', (600, 600), '#000000')
        image = Image.blend(image, shade, 0.35)
        draw = ImageDraw.Draw(image)
        title_font, author_font = font(50, True), font(28)
        y = 60
        for line in wrap(draw, cover_title, title_font, 500)[:5]:
            draw.text((50, y), line, font=title_font, fill='#ffffff', stroke_width=3, stroke_fill='#000000')
            y += 60
        draw.text((50, 525), author[:34], font=author_font, fill='#ffffff', stroke_width=2, stroke_fill='#000000')
        image.save(path, quality=88)
        return
    dark, light = PALETTES[seed % len(PALETTES)]
    image = Image.new('RGB', (600, 600), dark)
    draw = ImageDraw.Draw(image)
    shape = seed % 4
    if shape == 0:
        draw.ellipse((330, 60, 560, 290), fill=light)
    elif shape == 1:
        for k in range(6):
            draw.rectangle((0, 380 + k * 40, 600, 396 + k * 40), fill=light)
    elif shape == 2:
        draw.polygon([(0, 600), (300, 250), (600, 600)], fill=light)
    else:
        draw.rectangle((40, 40, 560, 560), outline=light, width=6)
    title_font, author_font = font(46, True), font(26)
    lines = wrap(draw, cover_title, title_font, 500)[:5]
    y = 90 if shape in (1, 2) else 300 - len(lines) * 28
    for line in lines:
        draw.text((50, y), line, font=title_font, fill='#fdf6e3', stroke_width=2, stroke_fill=dark)
        y += 56
    draw.text((50, 530), author[:34], font=author_font, fill='#fdf6e3', stroke_width=2, stroke_fill=dark)
    image.save(path, quality=88)


def draw_portrait(path, seed):
    """The face of a person who does not exist, so no real person stands in for an invented author.
    A plain drawn head and shoulders when there is no such face."""
    face = fetched('face', seed, 'https://thispersondoesnotexist.com/random-person.jpeg', 400)
    if face:
        Image.open(face).convert('RGB').resize((400, 400)).save(path)
        return
    image = Image.new('RGB', (400, 400), PALETTES[seed % len(PALETTES)][1])
    draw = ImageDraw.Draw(image)
    skin, hair, top = SKIN[seed % len(SKIN)], HAIR[(seed * 3) % len(HAIR)], PALETTES[(seed + 3) % len(PALETTES)][0]
    draw.ellipse((40, 300, 360, 560), fill=top)
    draw.rectangle((172, 250, 228, 320), fill=skin)
    draw.ellipse((120, 90, 280, 280), fill=skin)
    draw.pieslice((112, 70, 288, 250), 180, 360, fill=hair)
    if seed % 2:
        draw.rectangle((112, 160, 132, 300), fill=hair)
        draw.rectangle((268, 160, 288, 300), fill=hair)
    image.save(path)


def has_picture(index):
    return Image is not None and index % 4 == 1


# Raise this to draw every picture again in a library that already has them
PICTURES_VERSION = '2'
PICTURES_MARK = f'{DEV}/pictures-version.txt'
redo_pictures = Image is not None and os.path.exists(BOOKS) and (open(PICTURES_MARK).read().strip() if os.path.exists(PICTURES_MARK) else '1') != PICTURES_VERSION
redrawn = []  # folders whose cover changed in a library that already had it


# ---------- helpers ----------
def api(method, path, token=None, body=None, ok=(200, 201)):
    url = BASE + (path if path in ('/login', '/init') else '/api' + path)
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None)
    req.add_header('Content-Type', 'application/json')
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    else:
        req.add_header('x-return-tokens', 'true')
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            raw = res.read()
            try:
                return json.loads(raw)
            except ValueError:
                return raw.decode()
    except urllib.error.HTTPError as e:
        raise SystemExit(f'{method} {path} -> {e.code} {e.read().decode()[:200]}')


def rows(sql, *args):
    con = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()



def soft(method, path, token, body, timeout=90):
    """Like api(), for steps that reach the web: a failure is reported and the build goes on"""
    req = urllib.request.Request(f'{BASE}/api{path}', method=method, data=json.dumps(body).encode() if body is not None else None)
    req.add_header('Content-Type', 'application/json')
    req.add_header('Authorization', f'Bearer {token}')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read() or b'{}')
    except (urllib.error.URLError, OSError, ValueError) as e:
        print(f'  skipped {path}: {e}')
        return None


def write_db(sql, *args):
    con = sqlite3.connect(DB, timeout=30)
    try:
        con.execute(sql, args)
        con.commit()
    finally:
        con.close()


os.makedirs(BOOKS, exist_ok=True)
# What each user's password is right now. Normally all PASSWORD; older setups may differ until fixed below.
creds = dict(line.strip().split(':', 1) for line in open(CREDS) if ':' in line) if os.path.exists(CREDS) else {}
tokens = {}
if not status['isInit']:
    api('POST', '/init', body={'newRoot': {'username': 'root', 'password': PASSWORD}})
    print('created the root user')


def login(name):
    if name not in tokens:
        tokens[name] = api('POST', '/login', body={'username': name, 'password': creds.get(name, PASSWORD)})['user']['accessToken']
    return tokens[name]


# ---------- 1. files ----------
for folder in FOLDER_BOOKS:
    if not os.path.exists(f'{BOOKS}/{folder}'):
        os.makedirs(f'{BOOKS}/{folder}')
        shutil.copyfile(AUDIO, f'{BOOKS}/{folder}/audio.mp3')
created = covers = 0
for index, (folder, meta) in enumerate(books):
    path = f'{BOOKS}/{folder}'
    if os.path.exists(path):
        if redo_pictures and has_picture(index) and folder not in real_folders:
            draw_cover(f'{path}/cover.jpg', meta['title'], meta['authors'][0], index)
            redrawn.append(folder)
        continue
    os.makedirs(path)
    shutil.copyfile(AUDIO, f'{path}/audio.mp3')
    with open(f'{path}/metadata.json', 'w') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    if has_picture(index) and folder not in real_folders:
        draw_cover(f'{path}/cover.jpg', meta['title'], meta['authors'][0], index)
        covers += 1
    created += 1
print(f'book folders: {created} created ({covers} with a cover), {len(books) - created} already there ({len(redrawn)} covers made again)')

root = login('root')
if not rows("select 1 from libraries where mediaType = 'book'"):
    api('POST', '/libraries', root, {'name': 'Books', 'mediaType': 'book', 'folders': [{'fullPath': BOOKS}]})
    print('created the library')
library_id = rows("select id from libraries where mediaType = 'book' limit 1")[0][0]
expected = len(books) + len(FOLDER_BOOKS)
api('POST', f'/libraries/{library_id}/scan', root)
for _ in range(120):
    count = rows('select count(*) from libraryItems where libraryId = ?', library_id)[0][0]
    if count >= expected:
        break
    time.sleep(2)
print(f'library items: {count} (expected {expected})')
if count < expected:
    sys.exit('scan did not finish in time; run again')
time.sleep(3)

# Found by folder, not by name: Match can change a real book's title, and the server tidies some names
item_of = {rel: (li, b) for li, b, rel in rows('select li.id, li.mediaId, li.relPath from libraryItems li where li.libraryId = ?', library_id)}
missing = [folder for folder in list(title_of) + FOLDER_BOOKS if folder not in item_of]
if missing:
    sys.exit(f'not scanned yet: {missing[:5]}; run again')


def now_text():
    return time.strftime('%Y-%m-%d %H:%M:%S.000 +00:00', time.gmtime())


def forget_picture(kind, entity_id, table):
    """The server keeps shrunk copies of pictures and browsers keep them by the time of the last change"""
    cache = f'{DEV}/metadata/cache/{kind}'
    for name in os.listdir(cache) if os.path.isdir(cache) else []:
        if name.startswith(entity_id):
            os.remove(f'{cache}/{name}')
    write_db(f'update {table} set updatedAt = ? where id = ?', now_text(), entity_id)


for folder in redrawn:
    forget_picture('covers', item_of[folder][0], 'libraryItems')


def authors_of(folder):
    return [i for (i,) in rows('select ba.authorId from bookAuthors ba where ba.bookId = ? order by ba.createdAt, ba.rowid', item_of[folder][1])]


def series_of(folder):
    return [i for (i,) in rows('select bs.seriesId from bookSeries bs where bs.bookId = ? order by bs.createdAt, bs.rowid', item_of[folder][1])]


def author_named(name):
    found = rows('select id from authors where name = ? and libraryId = ?', name, library_id)
    if not found:
        sys.exit(f'author not found: {name}')
    return found[0][0]


def series_named(name):
    found = rows('select id from series where name = ? and libraryId = ?', name, library_id)
    if not found:
        sys.exit(f'series not found: {name}')
    return found[0][0]


matrix_author_id = [authors_of(f'seed-pair-{i + 1:02d}')[0] for i in range(N)]
matrix_series_id = {(i * 7 + 3) % N: series_of(f'seed-pair-{i + 1:02d}')[0] for i in range(N)}

# ---------- 1b. real books: ask the server to Match them, as the Match button does ----------
def real_title(folder):
    return rows('select b.title from books b where b.id = ?', item_of[folder][1])[0][0]


def match_real(folder):
    """A plain title search can return another book of the series first (book 1 is named like its series),
    so the server is asked for its search results and the one with this exact title is matched by its id."""
    wanted = title_of[folder]
    query = urllib.parse.urlencode({'provider': 'audible', 'title': wanted, 'author': REAL_AUTHOR})
    found = soft('GET', f'/search/books?{query}', root, None) or []
    exact = [r for r in found if isinstance(r, dict) and (r.get('title') or '').strip().lower() == wanted.lower() and r.get('asin')]
    body = {'provider': 'audible', 'overrideCover': True, 'overrideDetails': True}
    if exact:
        body['asin'] = exact[0]['asin']
    else:
        body.update(title=wanted, author=REAL_AUTHOR)
    return soft('POST', f'/items/{item_of[folder][0]}/match', root, body)


to_match = [folder for folder in real_folders if real_title(folder).lower() != title_of[folder].lower() or not rows('select 1 from books where id = ? and asin is not null', item_of[folder][1])]
if to_match:
    matched = sum(1 for folder in to_match if (match_real(folder) or {}).get('updated'))
    soft('POST', f'/authors/{authors_of(real_folders[0])[0]}/match', root, {'q': REAL_AUTHOR})
    wrong = [title_of[folder] for folder in real_folders if real_title(folder).lower() != title_of[folder].lower()]
    print(f'real books matched: {matched} of {len(to_match)}' + (f'; not the right book: {wrong}' if wrong else ''))

# ---------- 2. users ----------
existing = {u for (u,) in rows('select username from users')}
new_users = [('other', 'user', None)] + [(name, 'user', None) for name in REVIEWERS] + [('guest1', 'guest', None), ('restricted', 'user', {'accessExplicitContent': False, 'accessAllTags': False, 'itemTagsSelected': ['adult'], 'selectedTagsNotAccessible': True})]
for name, kind, permissions in new_users:
    if name not in existing:
        body = {'username': name, 'password': PASSWORD, 'type': kind, 'isActive': True}
        if permissions:
            body['permissions'] = permissions
        api('POST', '/users', root, body)
for user_id, name in rows('select id, username from users'):
    if creds.get(name, PASSWORD) != PASSWORD:
        api('PATCH', f'/users/{user_id}', root, {'password': PASSWORD})
        print(f'password put back for {name}')
creds = {name: PASSWORD for (name,) in rows('select username from users')}
with open(CREDS, 'w') as f:
    f.write('\n'.join(f'{name}:{PASSWORD}' for name in creds))
tokens.clear()
root = login('root')
for user_id, in rows('select id from users where isActive = 0'):
    api('PATCH', f'/users/{user_id}', root, {'isActive': True})
print(f'users: {len(rows("select 1 from users"))}')


# ---------- 3. reviews ----------
sent = 0


def review(user, entity_type, entity_id, body):
    global sent
    full = {'publicRating': None, 'publicReview': None, 'privateRating': None, 'privateNotes': None}
    full.update(body)
    api('PUT', f'/reviews/{entity_type}/{entity_id}', login(user), full)
    sent += 1


def apply_combo(i, entity_type, entity_id):
    (_, mine), o = combo(i)
    # An empty review removes any rating left over from testing by hand
    review('root', entity_type, entity_id, mine)
    for user, body in others_reviews(o, i):
        review(user, entity_type, entity_id, body)


for i in range(N):
    apply_combo(i, 'book', item_of[f'seed-book-{i + 1:02d}'][1])
    apply_combo(i, 'author', matrix_author_id[i])
    apply_combo(i, 'series', matrix_series_id[i])

# The busy series: everyone reviews everything, at length
long_review = text(1, 60)
for n in range(1, 5):
    book_id = item_of[f'seed-harbour-{n}'][1]
    review('root', 'book', book_id, {'publicRating': 5, 'publicReview': text(n, 14), 'privateRating': 4, 'privateNotes': text(n + 2, 9)})
    for k, user in enumerate(REVIEWERS + ['other']):
        review(user, 'book', book_id, {'publicRating': 1 + (n + k) % 5, 'publicReview': text(n + k, 3 + (k * 5) % 22)})
longest = (long_review + '\n\n') * 3
review('ines', 'book', item_of['seed-harbour-1'][1], {'publicRating': 5, 'publicReview': (longest * 4)[:10000]})
for entity_type, entity_id in [('series', series_named('Harbour Lights')), ('author', author_named(BUSY))]:
    review('root', entity_type, entity_id, {'publicRating': 5, 'publicReview': text(3, 12), 'privateRating': 5, 'privateNotes': text(5, 6)})
    for k, user in enumerate(REVIEWERS + ['other']):
        review(user, entity_type, entity_id, {'publicRating': 1 + k % 5, 'publicReview': text(k, 2 + (k * 7) % 25)})
review('root', 'book', item_of['seed-anthology'][1], {'publicRating': 4, 'publicReview': 'Four authors, and you can tell which chapters are whose.'})
for name, stars in [(HANA, 5), (IVO, 2)]:
    review('root', 'author', author_named(name), {'publicRating': stars})
review('alice', 'author', author_named(KIT), {'publicRating': 3, 'publicReview': 'Only read the one story, but it was the best in the book.'})
review('root', 'book', item_of['seed-explicit'][1], {'privateRating': 4, 'privateNotes': 'The restricted user should never see this book.'})
review('alice', 'book', item_of['seed-long-title'][1], {'publicRating': 4, 'publicReview': 'The title is longer than chapter one.'})
first_tale = item_of[FOLDER_BOOKS[0]][1]
review('root', 'book', first_tale, {'publicRating': 5, 'publicReview': 'Great start, loved the world building.', 'privateRating': 2, 'privateNotes': 'Author waffles in the middle chapters.'})
review('other', 'book', first_tale, {'publicRating': 4, 'publicReview': 'Lovely opening to the saga.', 'privateRating': 2})
review('root', 'author', authors_of(FOLDER_BOOKS[0])[0], {'privateRating': 4})
review('root', 'series', series_of(FOLDER_BOOKS[0])[0], {'publicRating': 4, 'publicReview': 'A two-book saga that gets better as it goes.', 'privateRating': 3})
# Real books get stars only: no invented opinions in words about a real author's work
for n, folder in enumerate(real_folders):
    book_id = item_of[folder][1]
    mine = {}
    if n % 2 == 0:
        mine['publicRating'] = 3 + n % 3
    if n % 3 == 0:
        mine['privateRating'] = 5 - n % 2
    review('root', 'book', book_id, mine)
    for k, user in enumerate(REVIEWERS[: n % 5]):
        review(user, 'book', book_id, {'publicRating': 3 + (n + k) % 3})
review('root', 'author', authors_of(real_folders[0])[0], {'publicRating': 5, 'privateRating': 5})
review('alice', 'author', authors_of(real_folders[0])[0], {'publicRating': 4})
review('root', 'series', series_of(real_folders[0])[0], {'publicRating': 5})
review('ben', 'series', series_of(real_folders[0])[0], {'publicRating': 4})
review('root', 'series', series_of(real_folders[-1])[0], {'privateRating': 4})
print(f'reviews sent: {sent}')

# ---------- 4. progress ----------
day = 86400000
now = int(time.time() * 1000)
for i in range(N):
    item = item_of[f'seed-book-{i + 1:02d}'][0]
    if i % 3 == 0:
        api('PATCH', f'/me/progress/{item}', root, {'isFinished': True, 'finishedAt': now - i * day, 'startedAt': now - (i + 9) * day})
    elif i % 3 == 1:
        # The audio is 20 seconds and the server marks a book finished with under 10 seconds left
        api('PATCH', f'/me/progress/{item}', root, {'isFinished': False})
        api('PATCH', f'/me/progress/{item}', root, {'progress': 0.4, 'currentTime': 8, 'duration': 20, 'hideFromContinueListening': False})
for n in range(1, 5):
    api('PATCH', f"/me/progress/{item_of[f'seed-harbour-{n}'][0]}", root, {'isFinished': True, 'finishedAt': now - (60 + n) * day})
for folder in ['seed-unrated-1', 'seed-unrated-2', 'seed-no-series', 'seed-long-title', 'seed-coauthored', real_folders[0], real_folders[1]]:
    api('PATCH', f'/me/progress/{item_of[folder][0]}', root, {'isFinished': True, 'finishedAt': now - 100 * day})
other = login('other')
for i in range(0, N, 4):
    api('PATCH', f"/me/progress/{item_of[f'seed-book-{i + 1:02d}'][0]}", other, {'isFinished': True, 'finishedAt': now - i * day})
print('progress set')


# ---------- 5. collections and playlists ----------
def items(folders):
    return [item_of[f][0] for f in folders]


matrix = [f'seed-book-{i + 1:02d}' for i in range(N)]
harbour = [f'seed-harbour-{n}' for n in range(1, 5)]
have = {n for (n,) in rows('select name from collections')}
for name, description, folders in [
    ('Harbour Lights, complete', 'All four books plus the anthology that sits between them.', harbour + ['seed-anthology']),
    ('Big collection', 'Forty books, to see how a long collection behaves. ' + text(2, 6), matrix[:40]),
    ('One book only', None, ['seed-no-series']),
    ('Odd ones out', 'Long titles, unusual characters, explicit and tagged books.', ['seed-long-title', 'seed-unicode', 'seed-explicit', 'seed-tagged', 'seed-anthology']),
    ('Never rated', 'Books nobody has rated.', ['seed-unrated-1', 'seed-unrated-2', 'seed-unrated-3', 'seed-no-series']),
    ('Jamie McFarlane', 'The two real series.', real_folders),
]:
    if name not in have:
        body = {'libraryId': library_id, 'name': name, 'books': items(folders)}
        if description:
            body['description'] = description
        api('POST', '/collections', root, body)

have = {(n, u) for n, u in rows('select p.name, u.username from playlists p join users u on u.id = p.userId')}
for user, name, description, folders in [
    ('root', 'Road trip', 'Five to get through on the drive north.', harbour + ['seed-coauthored']),
    ('root', 'Long playlist', 'Thirty items.', matrix[5:35]),
    ('root', 'Just one', None, ['seed-unicode']),
    ('root', 'Finished but not rated', 'For checking against the home shelf.', ['seed-book-01', 'seed-book-04', 'seed-unrated-1', 'seed-no-series']),
    ('other', "Other's playlist", 'Belongs to the user called other.', matrix[:6]),
]:
    if (name, user) not in have:
        body = {'libraryId': library_id, 'name': name, 'items': [{'libraryItemId': i} for i in items(folders)]}
        if description:
            body['description'] = description
        api('POST', '/playlists', login(user), body)

# ---------- 6. author and series details ----------
api('PATCH', f'/authors/{author_named(BUSY)}', root, {'description': text(0, 30), 'asin': 'B00TESTDEE'})
api('PATCH', f'/authors/{author_named(PROLIFIC)}', root, {'description': f'Author of the forty-five {LONG_SERIES} mysteries. Test note: each book in that series holds one combination of my review and other users reviews.'})
for i in range(N):
    api('PATCH', f'/authors/{matrix_author_id[i]}', root, {'description': f'{blurb(i + 200)} Test note: {combo_note(i)}.'})
    api('PATCH', f'/series/{matrix_series_id[i]}', root, {'description': f'Test note: {combo_note(i)}.'})
# The server only takes an author picture from a web address and refuses local ones, so the file and its path are written directly
drawn = 0
if Image is not None:
    os.makedirs(f'{DEV}/metadata/authors', exist_ok=True)
    pictured = [matrix_author_id[i] for i in range(N) if has_picture(i)] + [author_named(BUSY), author_named(PROLIFIC), author_named(HANA)]
    for seed, author in enumerate(pictured):
        path = f'{DEV}/metadata/authors/{author}.png'
        if redo_pictures or not os.path.exists(path):
            draw_portrait(path, seed)
            write_db('update authors set imagePath = ? where id = ?', path, author)
            forget_picture('images', author, 'authors')
            drawn += 1
print(f'collections, playlists, author and series details done ({drawn} author pictures made)')

# ---------- 7. podcasts ----------
# One podcast for each of a few combinations of my review and other users' reviews, two episodes each
redrawn_podcasts = []
PODCASTS_LIST = [(0, 'The Long Way Round', 'Maeve Kavanagh'), (4, 'Signal & Noise', 'Idris Novak'), (7, 'Kitchen Table Histories (Archive)', 'Agnes Rowntree'), (18, 'Small Hours', 'Kofi Adler'),
                 (36, "Don't Quote Me", 'Sylvie Laurent'), (44, 'Field Notes, Volume Two', 'Arlo Draycott')]
for index, (i, name, host) in enumerate(PODCASTS_LIST):
    notes.append(('Podcast', name, combo_note(i)))
    path = f'{PODCASTS}/seed-podcast-{i + 1:02d}'
    if os.path.exists(path):
        if redo_pictures and has_picture(index):
            draw_cover(f'{path}/cover.jpg', name, host, index + 500)
            redrawn_podcasts.append(f'seed-podcast-{i + 1:02d}')
        continue
    os.makedirs(path)
    for n in (1, 2):
        shutil.copyfile(AUDIO, f'{path}/Episode {n}.mp3')
    with open(f'{path}/metadata.json', 'w') as f:
        json.dump({'title': name, 'author': host, 'description': f'{blurb(index + 300)} Test note: {combo_note(i)}.', 'genres': ['Test Data']}, f, indent=2)
    if has_picture(index):
        draw_cover(f'{path}/cover.jpg', name, host, index + 500)
if not rows("select 1 from libraries where mediaType = 'podcast'"):
    api('POST', '/libraries', root, {'name': 'Podcasts', 'mediaType': 'podcast', 'folders': [{'fullPath': PODCASTS}]})
    print('created the podcast library')
podcast_library_id = rows("select id from libraries where mediaType = 'podcast' limit 1")[0][0]
api('POST', f'/libraries/{podcast_library_id}/scan', root)
for _ in range(60):
    podcast_id = {rel: pid for pid, rel in rows('select li.mediaId, li.relPath from libraryItems li where li.libraryId = ?', podcast_library_id)}
    if all(f'seed-podcast-{i + 1:02d}' in podcast_id for i, _, _ in PODCASTS_LIST):
        break
    time.sleep(2)
else:
    sys.exit('podcast scan did not finish in time; run again')
for item_id, rel in rows('select li.id, li.relPath from libraryItems li where li.libraryId = ?', podcast_library_id):
    if rel in redrawn_podcasts:
        forget_picture('covers', item_id, 'libraryItems')
for i, _, _ in PODCASTS_LIST:
    apply_combo(i, 'podcast', podcast_id[f'seed-podcast-{i + 1:02d}'])
print(f'podcasts: {len(PODCASTS_LIST)}')

# ---------- 8. the list of what holds what ----------
with open(f'{DEV}/test-library.txt', 'w') as f:
    f.write('What ratings each test item was given. "my review" is the root user. Rebuilt by seed.py.\n')
    for kind in ['Book', 'Author', 'Series', 'Podcast']:
        f.write(f'\n{kind}\n')
        for _, name, holds in sorted(n for n in notes if n[0] == kind):
            f.write(f'  {name}: {holds}\n')
print(f'wrote {DEV}/test-library.txt')
if Image is not None:
    with open(PICTURES_MARK, 'w') as f:
        f.write(PICTURES_VERSION)

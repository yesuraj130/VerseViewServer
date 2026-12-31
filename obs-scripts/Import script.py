

# ============================================================
# JESUS SONGBOOK TAMIL -> VERSEVIEW JSON
# VERSION 8
# ============================================================

!pip -q install requests beautifulsoup4 lxml

import re
import json
import time
import random
import requests
import unicodedata

from bs4 import BeautifulSoup, NavigableString, Tag
from urllib.parse import urljoin, urlparse
from datetime import datetime, timezone
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


# ============================================================
# SETTINGS
# ============================================================

BASE_URL = "https://jesussongbook.com"
INDEX_URL = BASE_URL + "/tamil/"

OUTPUT_FILE = "verseview_tamil_test_v8.json"

TEST_MODE = True
TEST_COUNT = 10
RANDOM_SEED = 42

REQUEST_DELAY = 0.5

FIELDS = [
    "id", "name", "cat", "font", "font2", "timestamp",
    "yvideo", "bkgndfname", "key", "copy", "notes",
    "lyrics", "lyrics2", "title2", "tags", "slideseq",
    "rating", "chordsavailable", "usagecount", "subcat",
    "slidelabels", "writer", "composer", "singer", "year",
    "language", "source_name", "source_slug", "source_url",
    "source_updated"
]


# ============================================================
# HTTP SESSION
# ============================================================

session = requests.Session()

retry = Retry(
    total=4,
    connect=4,
    read=4,
    backoff_factor=1,
    status_forcelist=[429, 500, 502, 503, 504],
    allowed_methods=["GET"]
)

adapter = HTTPAdapter(max_retries=retry)
session.mount("https://", adapter)
session.mount("http://", adapter)

session.headers.update({
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
    ),
    "Accept-Language": "ta,en-US;q=0.9,en;q=0.8"
})


def get_soup(url):
    response = session.get(url, timeout=30)
    response.raise_for_status()

    html = response.content.decode("utf-8", errors="replace")

    return BeautifulSoup(html, "lxml"), response


# ============================================================
# GENERAL HELPERS
# ============================================================

def clean_text(value):
    if value is None:
        return ""

    value = unicodedata.normalize("NFC", str(value))
    value = value.replace("\xa0", " ")
    value = re.sub(r"\s+", " ", value)

    return value.strip()


def is_tamil(text):
    return bool(re.search(r"[\u0B80-\u0BFF]", text or ""))


def get_slug(url):
    path = urlparse(url).path.strip("/")
    return path.split("/")[-1] if path else ""


def is_navigation_text(text):
    text = clean_text(text).lower()

    # Specific UI phrases only (avoid broad single words like "home", "search", "songs")
    blocked_phrases = [
        "skip to content",
        "skip to main",
        "know the writer",
        "tell us",
        "தெரியுமா",
        "சொல்லுங்கள்",
        "new year countdown",
        "countdown with your church",
        "copy for vv",
        "add to church screen",
        "show on screen",
        "திரையில் காட்டு",
        "நகலெடு"
    ]
    blocked_exact = {
        "அ−", "அ+", "தமிழ்", "tanglish", "both", "இரண்டும்",
        "search", "தேடு", "home", "முகப்பு", "songs", "பாடல்கள்",
        "save", "சேமி", "more", "மேலும்"
    }

    if text in blocked_exact:
        return True
    return any(phrase in text for phrase in blocked_phrases)


# ============================================================
# METADATA LABELS
# ============================================================

LABEL_PATTERNS = {
    "writer": [
        r"^எழுதியவர்\s*Words$",
        r"^எழுதியவர்$",
        r"^Words$"
    ],

    "composer": [
        r"^இசை\s*Tune$",
        r"^இசையமைத்தவர்\s*Composer$",
        r"^இசை$",
        r"^Tune$",
        r"^Composer$",
        r"^Music$"
    ],

    "singer": [
        r"^பாடியவர்\s*Sung\s*by$",
        r"^பாடியவர்$",
        r"^Sung\s*by$"
    ],

    "year": [
        r"^ஆண்டு\s*Year$",
        r"^ஆண்டு$",
        r"^Year$"
    ],

    "category": [
        r"^வகை\s*[·•]\s*Category\s*:?$",
        r"^வகை\s*Category\s*:?$",
        r"^Category\s*:?$",
        r"^வகை$"
    ]
}


def identify_exact_label(text):
    text = clean_text(text)

    for field, patterns in LABEL_PATTERNS.items():
        for pattern in patterns:
            if re.fullmatch(pattern, text, flags=re.IGNORECASE):
                return field

    return None


def identify_label_in_element(element):
    """
    Identify a label using the complete text of an HTML element.
    This handles labels split across nested spans or other tags.
    """

    if not isinstance(element, Tag):
        return None

    text = clean_text(element.get_text(" ", strip=True))

    return identify_exact_label(text)


def find_label_element(soup, field):
    """
    Find the smallest HTML element whose complete text
    matches the requested metadata label.
    """

    candidates = []

    for element in soup.find_all(True):

        if identify_label_in_element(element) == field:
            candidates.append(element)

    if not candidates:
        return None

    # Prefer the smallest matching element.
    candidates.sort(
        key=lambda element: len(str(element))
    )

    return candidates[0]


# ============================================================
# METADATA VALUE EXTRACTION
# ============================================================

def clean_metadata_value(text, field):
    text = clean_text(text)

    if not text:
        return ""

    if is_navigation_text(text):
        return ""

    if identify_exact_label(text):
        return ""

    if len(text) > 250:
        return ""

    if field == "year":
        match = re.fullmatch(r"(1[5-9]\d{2}|20\d{2})", text)
        return match.group(1) if match else ""

    if text.lower() in [
        "words", "tune", "sung by",
        "composer", "music", "category", "year"
    ]:
        return ""

    return text


def get_following_siblings(label_element):
    """
    Get only nodes following the label inside its immediate parent.

    If the label itself is the container, continue with its siblings.
    """

    parent = label_element.parent

    if not isinstance(parent, Tag):
        return []

    return list(label_element.next_siblings)


def extract_metadata_value(soup, field):
    """
    Extract a metadata value adjacent to its label.

    Handles structures such as:

        <p>
            <strong>எழுதியவர் Words</strong>
            <br>
            Sarah Navaroji
        </p>

    Also handles labels and values in adjacent elements.
    """

    label_element = find_label_element(soup, field)

    if label_element is None:
        return ""

    # First inspect siblings inside the same parent.
    siblings = get_following_siblings(label_element)

    # If no value is found there, inspect following siblings
    # of the label's parent. This supports separate paragraphs.
    if not siblings:
        parent = label_element.parent

        if isinstance(parent, Tag):
            siblings = list(parent.next_siblings)

    for sibling in siblings:

        if isinstance(sibling, NavigableString):
            text = clean_text(str(sibling))

            if not text:
                continue

            if identify_exact_label(text):
                break

            value = clean_metadata_value(text, field)

            if value:
                return value

        elif isinstance(sibling, Tag):

            if sibling.name in [
                "script", "style", "button",
                "nav", "footer", "header"
            ]:
                continue

            sibling_field = identify_label_in_element(sibling)

            if sibling_field:
                break

            text = clean_text(
                sibling.get_text(" ", strip=True)
            )

            if not text:
                continue

            if is_navigation_text(text):
                return ""

            value = clean_metadata_value(text, field)

            if value:
                return value

    return ""


# ============================================================
# CATEGORY EXTRACTION
# ============================================================

def extract_categories(soup):
    """
    Extract category links only from the category label's
    immediate HTML container.

    Does not scan the remaining page or related-song links.
    """

    label_element = find_label_element(soup, "category")

    if label_element is None:
        return ""

    categories = []

    for sibling in get_following_siblings(label_element):

        if isinstance(sibling, NavigableString):
            if clean_text(str(sibling)):
                # Stop if actual text appears after the label.
                # Whitespace between label and link is ignored.
                continue

        elif isinstance(sibling, Tag):

            if sibling.name in ["br", "span"]:
                continue

            if sibling.name == "a":
                # Keep only the Tamil label (strip nested <small> English sub-labels)
                parts = []
                for child in sibling.children:
                    if isinstance(child, Tag) and child.name == "small":
                        continue
                    parts.append(child.get_text(" ", strip=True) if isinstance(child, Tag) else str(child))
                text = clean_text(" ".join(parts))

                if (
                    text
                    and is_tamil(text)
                    and not is_navigation_text(text)
                    and text not in categories
                ):
                    categories.append(text)

                continue

            # Do not move into other page sections.
            break

    return "; ".join(categories)


# ============================================================
# TITLE EXTRACTION
# ============================================================

def extract_titles(soup):
    heading = soup.find("h1")

    if not heading:
        return "", ""

    tl_span = heading.find("span", class_="tl-title")
    if tl_span is not None:
        english_title = clean_text(tl_span.get_text(" ", strip=True))
        ta_parts = []
        for child in heading.children:
            if child is tl_span:
                continue
            ta_parts.append(child.get_text(" ", strip=True) if isinstance(child, Tag) else str(child))
        tamil_title = clean_text(" ".join(ta_parts))
        return tamil_title.strip(" .…"), english_title.strip(" .…")

    raw = clean_text(
        heading.get_text(" ", strip=True)
    )

    raw = re.sub(r"\s*…\s*", "…", raw)

    parts = [
        clean_text(x)
        for x in raw.split("…")
        if clean_text(x)
    ]

    if len(parts) >= 2:
        tamil_title = parts[0]
        english_title = parts[1]
    elif is_tamil(raw):
        tamil_title = raw
        english_title = ""
    else:
        tamil_title = ""
        english_title = raw

    return tamil_title.strip(" .…"), english_title.strip(" .…")


# ============================================================
# SONG INDEX
# ============================================================


def is_song_url(url):
    parsed = urlparse(url)

    if parsed.netloc and "jesussongbook.com" not in parsed.netloc:
        return False

    parts = parsed.path.strip("/").split("/")

    if len(parts) != 2:
        return False

    if parts[0].lower() != "tamil":
        return False

    slug = parts[1].lower()

    excluded = {
        "page", "category", "tag", "author",
        "feed", "search", "wp-json",
        "about", "contact", "privacy",
        "terms", "login", "register", "a-z"
    }

    return bool(slug) and slug not in excluded


def find_song_urls():
    print("Reading Tamil song index pages...")

    found = set()
    visited_pages = set()
    page_number = 1

    while True:

        if page_number == 1:
            page_url = INDEX_URL
        else:
            page_url = urljoin(
                INDEX_URL,
                f"page/{page_number}/"
            )

        if page_url in visited_pages:
            break

        visited_pages.add(page_url)

        print(f"\nReading index page {page_number}: {page_url}")

        try:
            soup, _ = get_soup(page_url)
        except requests.RequestException as exc:
            print(f"Could not read index page: {exc}")
            break

        main = soup.find("main") or soup.body or soup

        page_songs = set()

        for anchor in main.find_all("a", href=True):

            full_url = urljoin(BASE_URL, anchor["href"])
            full_url = full_url.split("#")[0].split("?")[0]

            if is_song_url(full_url):
                page_songs.add(full_url.rstrip("/") + "/")

        if not page_songs:
            print("No song links found. Stopping.")
            break

        new_songs = page_songs - found
        found.update(page_songs)

        print("Songs on this page:", len(page_songs))
        print("New songs found:", len(new_songs))
        print("Total unique songs:", len(found))

        time.sleep(REQUEST_DELAY)
        page_number += 1

    result = sorted(found)

    print("\nIndex pages visited:", len(visited_pages))
    print("Song URLs found:", len(result))

    return result

# ============================================================


# ============================================================
# YOUTUBE
# ============================================================

def extract_youtube(soup):
    for tag in soup.find_all(attrs={"data-yt": True}):
        yt_id = clean_text(tag.get("data-yt", ""))
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", yt_id):
            return yt_id

    source = str(soup)

    patterns = [
        r"youtube\.com/watch\?v=([A-Za-z0-9_-]{11})",
        r"youtube\.com/embed/([A-Za-z0-9_-]{11})",
        r"youtu\.be/([A-Za-z0-9_-]{11})",
        r"youtube-nocookie\.com/embed/([A-Za-z0-9_-]{11})"
    ]

    for pattern in patterns:
        match = re.search(pattern, source)

        if match:
            return match.group(1)

    return ""


# ============================================================
# LYRICS
# ============================================================

def remove_inline_tanglish(text):
    text = clean_text(text)

    if not is_tamil(text):
        return ""

    return text


def extract_tamil_lines(tag):
    if not isinstance(tag, Tag):
        return []

    # Prefer explicit Tamil line spans so Tanglish (.tl) and UI labels never leak in
    ta_spans = tag.find_all("span", class_="ta")
    if ta_spans:
        lines = []
        for sp in ta_spans:
            text = remove_inline_tanglish(sp.get_text(" ", strip=True))
            if text:
                lines.append(text)
        return lines

    result = []
    skipped_tags = {"small", "button", "script", "style", "svg", "nav"}

    for node in tag.find_all(string=True):
        if not isinstance(node, NavigableString):
            continue

        skip = False
        for parent in node.parents:
            if not isinstance(parent, Tag):
                break
            if parent.name in skipped_tags:
                skip = True
                break
            classes = parent.get("class") or []
            if "tl" in classes or "tl-title" in classes or "sec-label" in classes:
                skip = True
                break
            if parent is tag:
                break
        if skip:
            continue

        text = remove_inline_tanglish(str(node))
        if text:
            result.append(text)

    return result


def is_section_heading(tag):
    if not isinstance(tag, Tag):
        return False

    if tag.name not in ["h2", "h3", "h4"]:
        return False

    return is_tamil(
        clean_text(tag.get_text(" ", strip=True))
    )


def clean_section_heading(text):
    text = clean_text(text)

    match = re.match(
        r"^([\u0B80-\u0BFF][\u0B80-\u0BFF\s\d\-]*)",
        text
    )

    return clean_text(match.group(1)) if match else text


def find_lyrics_container(soup):
    selectors = [
        ".lyrics",
        ".entry-content",
        ".post-content",
        ".wp-block-post-content",
        "article",
        "main"
    ]

    candidates = []

    for selector in selectors:
        for element in soup.select(selector):
            if selector == ".lyrics":
                return element
            text = element.get_text(" ", strip=True)

            count = len(
                re.findall(r"[\u0B80-\u0BFF]", text)
            )

            if count:
                candidates.append((count, element))

    if candidates:
        candidates.sort(
            key=lambda item: item[0],
            reverse=True
        )

        return candidates[0][1]

    return soup.body or soup


def extract_lyrics(soup):
    container = find_lyrics_container(soup)

    headings = [
        tag
        for tag in container.find_all(["h2", "h3", "h4"])
        if is_section_heading(tag)
    ]

    slides = []
    slide_labels = []

    for heading in headings:
        label = clean_section_heading(
            heading.get_text(" ", strip=True)
        )

        if not label:
            continue

        lines = []

        for sibling in heading.next_siblings:

            if isinstance(sibling, Tag):

                if is_section_heading(sibling):
                    break

                if sibling.name in ["p", "div", "section"]:

                    paragraphs = sibling.find_all("p")

                    if paragraphs:
                        for paragraph in paragraphs:
                            lines.extend(
                                extract_tamil_lines(paragraph)
                            )
                    else:
                        lines.extend(
                            extract_tamil_lines(sibling)
                        )

            elif isinstance(sibling, NavigableString):

                text = clean_text(str(sibling))

                if is_tamil(text):
                    text = remove_inline_tanglish(text)

                    if text:
                        lines.append(text)

        # Preserve intentional repeated worship lines
        cleaned_lines = [clean_text(line) for line in lines if clean_text(line)]

        if cleaned_lines:
            slides.append((label, cleaned_lines))
            slide_labels.append(label)

    if not slides:
        fallback = []
        # Scope fallback strictly to lyric line paragraphs so credits/breadcrumbs don't leak in
        line_tags = container.find_all("p", class_="line") or (
            container.find_all("p") if "lyrics" in (container.get("class") or []) else []
        )

        for paragraph in line_tags:
            fallback.extend(
                extract_tamil_lines(paragraph)
            )

        if fallback:
            slides.append(("பல்லவி", fallback))
            slide_labels.append("பல்லவி")

    slide_texts = []
    final_labels = []

    for label, lines in slides:
        if lines:
            slide_texts.append("<BR>".join(lines))
            final_labels.append(label)

    return (
        "<slide>".join(slide_texts),
        final_labels
    )


# ============================================================
# SOURCE UPDATED
# ============================================================

def extract_source_updated(soup):
    tags = [
        soup.find(
            "meta",
            property="article:modified_time"
        ),
        soup.find(
            "meta",
            attrs={"name": "last-modified"}
        ),
        soup.find(
            "time",
            attrs={"datetime": True}
        )
    ]

    for tag in tags:
        if not tag:
            continue

        value = (
            tag.get("content")
            or tag.get("datetime")
            or tag.get_text(" ", strip=True)
        )

        value = clean_text(value)

        if value:
            return value

    return ""


# ============================================================
# EXTRACT ONE SONG
# ============================================================

def extract_song(url):
    soup, _ = get_soup(url)

    name, title2 = extract_titles(soup)

    lyrics, slidelabels = extract_lyrics(soup)

    song = {
        "name": name,
        "font": "Baloo Thambi",
        "language": "ta",
        "source_name": "Jesus Songbook",
        "source_slug": get_slug(url),
        "source_url": url
    }

    optional_values = {
        "cat": extract_categories(soup),
        "writer": extract_metadata_value(soup, "writer"),
        "composer": extract_metadata_value(soup, "composer"),
        "singer": extract_metadata_value(soup, "singer"),
        "year": extract_metadata_value(soup, "year"),
        "yvideo": extract_youtube(soup),
        "title2": title2,
        "lyrics": lyrics,
        "source_updated": extract_source_updated(soup)
    }

    for field, value in optional_values.items():
        value = clean_text(value)

        if value:
            song[field] = value

    if slidelabels:
        song["slidelabels"] = [clean_text(x) for x in slidelabels if clean_text(x)]

    song = {
        field: song[field]
        for field in FIELDS
        if field in song and song[field] not in ["", None, []]
    }

    if not song.get("name"):
        raise ValueError("Tamil title not found")

    if not song.get("lyrics"):
        raise ValueError("Tamil lyrics not found")

    return song


# ============================================================
# MAIN
# ============================================================

print("\nStarting Version 8...\n")

all_urls = find_song_urls()

if not all_urls:
    raise RuntimeError("No song URLs found.")

if TEST_MODE:
    random.seed(RANDOM_SEED)

    selected_urls = random.sample(
        all_urls,
        min(TEST_COUNT, len(all_urls))
    )

    print(
        f"\nSelected {len(selected_urls)} songs "
        f"for testing (seed={RANDOM_SEED})."
    )
else:
    selected_urls = all_urls

songs = []
failed = []

for index, url in enumerate(selected_urls, start=1):

    print(f"\n[{index}] Reading: {url}")

    try:
        song = extract_song(url)
        songs.append(song)

        print("  Name:", song.get("name", ""))
        print("  Title2:", song.get("title2", ""))
        print("  Category:", song.get("cat", ""))
        print("  Writer:", song.get("writer", ""))
        print("  Composer:", song.get("composer", ""))
        print("  Singer:", song.get("singer", ""))
        print("  Year:", song.get("year", ""))
        print("  YouTube:", song.get("yvideo", ""))
        print(
            "  Lyrics characters:",
            len(song.get("lyrics", ""))
        )
        print(
            "  Slide labels:",
            song.get("slidelabels", "")
        )

        time.sleep(REQUEST_DELAY)

    except Exception as exc:
        print("  FAILED:", str(exc))

        failed.append({
            "url": url,
            "error": str(exc)
        })


# ============================================================
# SPECIAL KNOWN-GOOD TEST
# ============================================================

print("\n" + "=" * 60)
print("SPECIAL TEST: UM PAADHAM")
print("=" * 60)

try:
    special = extract_song(
        BASE_URL + "/tamil/um-paadham/"
    )

    for field in [
        "name", "title2", "writer",
        "composer", "singer", "year", "cat"
    ]:
        print(
            f"{field:12s}: "
            f"{special.get(field, '[NOT FOUND]')}"
        )

except Exception as exc:
    print("Special test failed:", exc)


# ============================================================
# EXPORT JSON
# ============================================================

export_data = {
    "format": "verseview-songs",
    "version": 1,
    "exportedAt": datetime.now(timezone.utc).isoformat(),
    "songCount": len(songs),
    "fields": FIELDS,
    "songs": songs
}

with open(
    OUTPUT_FILE,
    "w",
    encoding="utf-8"
) as file:

    json.dump(
        export_data,
        file,
        ensure_ascii=False,
        indent=2
    )


# ============================================================
# FIELD REPORT
# ============================================================

print("\n" + "=" * 60)
print("EXPORT SUMMARY")
print("=" * 60)

print("Index URLs:", len(all_urls))
print("Selected:", len(selected_urls))
print("Exported:", len(songs))
print("Failed:", len(failed))
print("Fields:", len(FIELDS))
print("Output:", OUTPUT_FILE)


print("\nFIELD AVAILABILITY")
print("-" * 60)

for field in FIELDS:

    count = sum(
        1
        for song in songs
        if field in song and song[field] not in ["", None]
    )

    print(
        f"{field:18s} "
        f"{count:3d}/{len(songs)}"
    )


# ============================================================
# LYRICS VALIDATION
# ============================================================

print("\nLYRICS FORMAT CHECK")
print("-" * 60)

for index, song in enumerate(songs, start=1):

    lyrics = song.get("lyrics", "")
    has_bs_br = "\\<BR>" in lyrics
    has_bs_slide = "\\<slide>" in lyrics

    print(
        f"[{index}] "
        f"{song.get('name', '')[:30]} | "
        f"<BR>: {'<BR>' in lyrics} | "
        f"<slide>: {'<slide>' in lyrics} | "
        f"Backslash BR: {has_bs_br} | "
        f"Backslash slide: {has_bs_slide} | "
        f"Tamil: {is_tamil(lyrics)}"
    )


# ============================================================
# JSON VALIDATION
# ============================================================

with open(
    OUTPUT_FILE,
    "r",
    encoding="utf-8"
) as file:

    check_data = json.load(file)

assert check_data["format"] == "verseview-songs"
assert check_data["version"] == 1
assert check_data["fields"] == FIELDS
assert check_data["songCount"] == len(songs)

for song in check_data["songs"]:
    assert "name" in song
    assert "lyrics" in song

    if "slidelabels" in song:
        assert isinstance(song["slidelabels"], list)
        assert len(song["slidelabels"]) == len(song["lyrics"].split("<slide>"))

    for value in song.values():
        assert value is not None
        assert value != ""
        assert value != []

print("\nJSON validation: PASSED")
print("Version 8 export completed.")

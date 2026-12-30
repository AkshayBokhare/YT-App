"""YouTube tags, hashtags, description and upload time for a script, based on live search data.

Phrases come from YouTube's search suggestions (what people type right now, per country).
With an optional YouTube Data API key, tags of the most-viewed recent videos are added.
Only short search phrases leave this PC, never the whole script.
"""

import json
import os
import re
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen
from zoneinfo import ZoneInfo

KEY_FILE = Path(__file__).parent / "youtube_api_key.txt"
AUDIENCES = {
    "both": ["US", "IN", "PK", "PH", "ID", "SG"],
    "us": ["US"],
    "asia": ["IN", "PK", "PH", "ID", "SG"],
}
MAX_TAG_CHARS = 480  # YouTube allows 500 for the whole tags box
WORD = re.compile(r"[a-z0-9\u0900-\u0963\u0966-\u097f]+(?:['’][a-z]+)?")

STOP = set("""a about above after again all almost also always am an and any are as at back be because been before being
below best better between big both but by can come could day did do does doing done don't down each even ever every few find
first for from get gets give go goes going good got great had has have having he hello her here hey hi him his how i i'm
if in into is it it's its just keep know last less let let's like little ll long look lot made make makes many may me
mean might more most much must my need never new next no not nothing now of off ok on once one only or other our out over
own people put really right said same say see she should show so some someone something still such take tell than thank
thanks that that's the their them then there these they thing things this those three through time to today together too
two under until up us use used very want was watch watching way we we'll we're welcome well were what when where which
while who whole why will with without won't work would year years yes yet you you'll you're your yourself
subscribe subscribed channel video videos comment share guys friends minute minutes explore lasts holds
है हैं था थे थी हो होता होती होते हूं हूँ का की के को में से पर और या भी तो ही यह ये वह वो इस उस इन उन एक कि जो जब तब
अब यहां वहां क्या क्यों कैसे कौन कब कहां कहाँ नहीं न मत बहुत कुछ सब सभी अपना अपने अपनी आप हम मैं मेरा मेरे मेरी तुम
आपका आपके आपकी हमारे हमारा हमारी कर करना करने करते करता करती करें किया गया गई गए रहा रहे रही ने लिए साथ बाद पहले
फिर रहता रहती रहते लेकिन उसकी उसका उसके उसने उसे इसके इसकी दोस्तों नमस्ते स्वागत वीडियो चैनल सब्सक्राइब लाइक शेयर धन्यवाद आज देखिए""".split())
# Searches for a different kind of content: tagging these would mislead viewers.
OTHER_FORMAT = set("""song songs lyrics karaoke ringtone status movie trailer game games gameplay drawing cartoon music dance
remix dj whatsapp episode serial download app apk rhyme rhymes craft model project roblox minecraft
गाना गाने सॉन्ग फिल्म मूवी कार्टून गेम""".split())
# Harmless words that can follow a topic without changing what the video is about.
NEUTRAL = set("""facts fact explained explanation information video videos shorts short guide tips meaning
interesting amazing""".split())


def words(text: str) -> list[str]:
    return [re.sub(r"['’]s$", "", w) for w in WORD.findall(text.lower())]


def content(text: str) -> list[str]:
    return [w for w in words(text) if w not in STOP and len(w) > 1 and not w.isdigit()]


def stem(w: str) -> str:
    return w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w


def seed_phrases(script: str, topic: str) -> list[str]:
    """The phrases that best describe the script; the user's own topic always comes first."""
    scores: Counter = Counter()
    clauses = [c for c in re.split(r"[.!?…।,;:\n]+", script) if c.strip()]
    single = Counter(stem(w) for w in content(script))
    for i, clause in enumerate(clauses):
        run: list[str] = []
        for w in words(clause) + [""]:
            if w and w not in STOP and len(w) > 1 and not w.isdigit():
                run.append(w)
                continue
            for n in (1, 2, 3):
                for k in range(len(run) - n + 1):
                    gram = run[k : k + n]
                    value = sum(single[stem(g)] for g in gram) / n + (n > 1)
                    scores[" ".join(gram)] += value * (1.5 if i < 2 else 1)
            run = []
    seeds = [" ".join(words(topic))] if words(topic) else []
    ranked = [p for p, _ in scores.most_common()]
    seeds += [p for p in ranked if " " in p][:5] + [p for p in ranked if " " not in p][:3]
    return list(dict.fromkeys(seeds))


def partial(phrase: str) -> str:
    """The phrase as if half typed. If YouTube completes it, people really search for it."""
    head, _, last = phrase.rpartition(" ")
    return f"{head} {last[:1]}" if head else last[: max(2, len(last) // 2)]


def get_json(url: str, params: dict):
    with urlopen(f"{url}?{urlencode(params)}", timeout=7) as r:
        return json.loads(r.read().decode("utf-8"))


def suggestions(query: str, region: str, lang: str) -> list[str] | None:
    try:
        data = get_json(
            "https://suggestqueries.google.com/complete/search",
            {"client": "firefox", "ds": "yt", "ie": "utf-8", "oe": "utf-8", "hl": lang, "gl": region, "q": query},
        )
        return [s.lower().strip() for s in data[1]]
    except Exception:
        return None


def relevant(phrase: str, vocab: set[str]) -> bool:
    """True when the phrase is about this script and not about something else that shares a word."""
    ws = content(phrase)
    raw = set(words(phrase))
    if not ws or len(phrase) > 60 or any(w in OTHER_FORMAT and stem(w) not in vocab for w in raw):
        return False
    if len({stem(w) for w in ws}) < len(ws):  # "system system"
        return False
    known = [w for w in ws if stem(w) in vocab]
    extra = [w for w in ws if stem(w) not in vocab and w not in NEUTRAL]
    return bool(known) and not extra


def api_key() -> str:
    if KEY_FILE.exists():
        return KEY_FILE.read_text(encoding="utf-8-sig").strip()
    return os.environ.get("YOUTUBE_API_KEY", "").strip()


def top_videos(query: str, regions: list[str], lang: str, key: str) -> list[dict]:
    """Most-viewed videos on the topic from the last 60 days, with their tags."""
    base = "https://www.googleapis.com/youtube/v3/"
    after = (datetime.now(timezone.utc) - timedelta(days=60)).strftime("%Y-%m-%dT%H:%M:%SZ")
    ids: list[str] = []
    for region in regions:
        found = get_json(base + "search", {
            "part": "id", "type": "video", "order": "viewCount", "maxResults": 15, "q": query,
            "publishedAfter": after, "regionCode": region, "relevanceLanguage": lang, "key": key,
        })
        ids += [i["id"]["videoId"] for i in found.get("items", [])]
    if not ids:
        return []
    data = get_json(base + "videos", {"part": "snippet,statistics", "id": ",".join(dict.fromkeys(ids)), "key": key})
    videos = [
        {
            "title": v["snippet"]["title"],
            "url": f"https://www.youtube.com/watch?v={v['id']}",
            "views": int(v.get("statistics", {}).get("viewCount", 0)),
            "tags": [t.lower().strip() for t in v["snippet"].get("tags", [])],
        }
        for v in data.get("items", [])
    ]
    return sorted(videos, key=lambda v: -v["views"])


def hashtag(phrase: str) -> str:
    return "#" + "".join(w.replace("'", "").replace("’", "") for w in words(phrase))


def describe(script: str, keywords: list[str], hashtags: list[str], hindi: bool) -> str:
    """Short description: a hook from the script, the top searches, a call to action, hashtags."""
    sentences = [s.strip() for s in re.split(r"(?<=[.!?…।])\s+|\n+", script) if s.strip()]
    key_stems = {stem(w) for k in keywords for w in content(k)}
    ranked = sorted(
        (s for s in sentences if len(content(s)) >= 2),
        key=lambda s: -len({stem(w) for w in content(s)} & key_stems) + sentences.index(s) * 0.4,
    )
    picked = sorted(ranked[:2], key=sentences.index)
    hook = " ".join(picked) if sum(map(len, picked)) <= 220 else " ".join(picked[:1])
    if len(hook) > 220:
        hook = hook[:217].rsplit(" ", 1)[0] + "…"
    parts = [hook] if hook else []
    distinct: list[str] = []
    for k in keywords:  # avoid "solar system, solar system facts, solar system planets"
        if len(distinct) < 3 and not any(set(content(k)) <= set(content(d)) or set(content(d)) <= set(content(k)) for d in distinct):
            distinct.append(k)
    if len(distinct) < 2:
        distinct = keywords[:3]
    if distinct:
        parts.append(("इस वीडियो में: " if hindi else "In this video: ") + ", ".join(distinct) + ("।" if hindi else "."))
    parts.append("ऐसे और वीडियो के लिए सब्सक्राइब करें। 🔔" if hindi else "Subscribe for more videos like this. 🔔")
    if hashtags:
        parts.append(" ".join(hashtags))
    return "\n\n".join(parts)


def upload_time(audience: str, shorts: bool) -> str:
    """Next good slot. Based on Buffer's 2026 study: long videos Sunday 10 AM, Shorts Friday 4-7 PM."""
    et, ist = ZoneInfo("America/New_York"), ZoneInfo("Asia/Kolkata")
    # For both: long = Sunday morning US / Sunday evening Asia; Shorts = Friday evening Asia / morning US.
    zone, hour = {
        ("both", False): (et, 10), ("us", False): (et, 10), ("asia", False): (ist, 10),
        ("both", True): (ist, 19), ("us", True): (et, 16), ("asia", True): (ist, 18),
    }[(audience, shorts)]
    now = datetime.now(zone)
    slot = (now + timedelta(days=((4 if shorts else 6) - now.weekday()) % 7)).replace(hour=hour, minute=0, second=0, microsecond=0)
    if slot <= now:
        slot += timedelta(days=7)

    def show(z, name):
        t = slot.astimezone(z)
        return f"{t:%A} {t.day} {t:%b}, {t.hour % 12 or 12}:{t:%M %p} {name}"

    times = [show(ist, "India"), show(et, "US Eastern")]
    if audience == "us":
        times.reverse()
    return f"Upload this {'Short' if shorts else 'video'} on {times[0]} ({times[1]})."


def analyse(script: str, topic: str, audience: str, shorts: bool) -> dict:
    regions = AUDIENCES[audience]
    text = f"{topic}\n{script}"
    hindi = len(re.findall(r"[\u0900-\u097f]", text)) > len(re.findall(r"[A-Za-z]", text))
    lang = "hi" if hindi else "en"
    vocab = {stem(w) for w in content(text)}
    seeds = seed_phrases(script, topic)

    freq = Counter(stem(w) for w in content(text))
    scores: Counter = Counter()
    seen_in: dict[str, set] = defaultdict(set)
    main_regions = [r for r in ("US", "IN") if r in regions]

    def search(jobs: list[tuple[float, str, str]]):
        """Look up (weight, query, region) and score the relevant phrases YouTube suggests."""
        with ThreadPoolExecutor(8) as pool:
            answers = list(pool.map(lambda j: suggestions(j[1], j[2], lang), jobs))
        if jobs and all(a is None for a in answers):
            raise ConnectionError("Couldn't reach YouTube. Check your internet connection and try again.")
        for (importance, query, region), found in zip(jobs, answers):
            for rank, phrase in enumerate(found or []):
                # YouTube always repeats the query itself, so that is not evidence of demand.
                if phrase != query and relevant(phrase, vocab):
                    scores[phrase] += (10 - min(rank, 9)) * importance
                    seen_in[phrase].add(region)

    topic_stems = {stem(w) for w in content(topic)}

    def weight(p):
        ws = content(p)
        on_topic = 1.5 if topic_stems and topic_stems <= {stem(w) for w in ws} else 1
        # Specific phrases beat single words; words repeated in the script beat passing mentions.
        return on_topic * scores[p] * (1.6 if len(ws) > 1 else 0.4) * (sum(freq[stem(w)] for w in ws) / len(ws)) ** 0.5

    search(
        [(1 / (1 + 0.2 * i), s, r) for i, s in enumerate(seeds) for r in regions]
        + [(1 / (1 + 0.2 * i), partial(s), r) for i, s in enumerate(seeds) for r in main_regions]
    )
    # Go deeper on the strongest topics: "solar system f" -> "solar system facts".
    letters = list(dict.fromkeys(w[0] for w in [w for w, _ in freq.most_common(8)] + sorted(NEUTRAL) if w[0].isascii() != hindi))[:12]
    strongest = ([seeds[0]] if topic.strip() else []) + sorted(scores, key=weight, reverse=True)
    search([(0.5, f"{p} {c}", r) for p in list(dict.fromkeys(strongest))[:2] for c in letters for r in main_regions])

    videos, note = [], ""
    key = api_key()
    if key and seeds:
        try:
            query = topic.strip() or (scores.most_common(1)[0][0] if scores else seeds[0])
            videos = top_videos(query, [r for r in ("US", "IN") if r in regions], lang, key)
            for v in videos:
                for tag in set(v["tags"]):
                    if relevant(tag, vocab):
                        scores[tag] += min(20, 4 + v["views"] / 100_000)
        except Exception:  # never include the error text: it can contain the key
            note = "The YouTube API key didn't work (wrong key, or daily limit reached), so only live searches were used."

    ranked, used = [], set()
    for p in sorted(scores, key=weight, reverse=True):
        same = frozenset(stem(w) for w in content(p))
        if same not in used:  # skip "planet facts" after "facts planets"
            used.add(same)
            ranked.append(p)

    multi = [p for p in ranked if len(content(p)) > 1]
    if len(multi) >= 3:
        ranked = multi  # single words are too broad to help a new video

    tags, size = [], 0
    for p in ranked[:20]:
        if size + len(p) + 1 <= MAX_TAG_CHARS:
            tags.append(p)
            size += len(p) + 1
    hashtags = list(dict.fromkeys(hashtag(p) for p in ranked if len(words(p)) <= (4 if hindi else 3)))[:4]
    if shorts and hashtags:
        hashtags.append("#shorts")
    keywords = [{"text": p, "regions": [r for r in regions if r in seen_in[p]]} for p in ranked[:8]]
    return {
        "hashtags": hashtags,
        "tags": tags,
        "keywords": keywords,
        "description": describe(script, ranked, hashtags, hindi),
        "upload_time": upload_time(audience, shorts),
        "videos": [{k: v[k] for k in ("title", "url", "views")} for v in videos[:5]],
        "note": note,
    }

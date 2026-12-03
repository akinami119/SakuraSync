#!/usr/bin/env python3
"""
Сборка бэкапа Tachimanga (.tmb) из библиотеки ReManga (library.json).

Что делает:
  1. Для каждого тайтла ищет его в Senkuro (через тот же GraphQL API, что и расширение).
  2. Скачивает список глав и отмечает прочитанными первые N глав (N из ReManga).
  3. Берёт ваш шаблонный бэкап Tachimanga, вставляет в него тайтлы, главы,
     6 категорий и пишет новый .tmb, который импортируется через
     Настройки -> Резервные копии -> Restore Backup.

Запуск (нужен Python 3.9+ и `pip install requests`):
  python build_tmb.py --template Tachimanga_backup_....tmb --library library.json --out my_library.tmb
  Пробный прогон на 5 тайтлах:   добавьте  --limit 5
Результаты поиска кэшируются в senkuro_cache.json: при обрыве просто запустите снова.
Спорные и не найденные тайтлы попадут в report.csv.
Исправления: файл overrides.csv вида  "название из ReManga";"поисковый запрос для Senkuro".
"""
import argparse, csv, hashlib, json, os, re, shutil, sqlite3, sys, tempfile, time, uuid, zipfile
from datetime import datetime

UA = "Tachiyomi (+https://github.com/keiyoushi/extensions-source)"
CACHE_FILE = "senkuro_cache.json"

Q_SEARCH = """query searchTachiyomiManga($query: String, $offset: Int) {
  mangaTachiyomiSearch(query: $query, offset: $offset) {
    mangas { id slug originalName { lang content } titles { lang content }
             alternativeNames { lang content } cover { original { url } } }
  }
}"""
Q_CHAPTERS = """query fetchTachiyomiChapters($mangaId: ID!) {
  mangaTachiyomiChapters(mangaId: $mangaId) {
    message
    chapters { id slug branchId name teamIds number volume createdAt updatedAt }
    teams { id slug name }
  }
}"""


def gql(api, op, query, variables):
    import requests
    for attempt in range(4):
        try:
            r = requests.post(api, json={"operationName": op, "query": query, "variables": variables},
                              headers={"User-Agent": UA, "Content-Type": "application/json",
                                       "Origin": api.replace("api.", ""), "Referer": api.replace("api.", "")},
                              timeout=30)
            r.raise_for_status()
            j = r.json()
            if "data" not in j or j["data"] is None:
                raise RuntimeError(str(j.get("errors"))[:300])
            return j["data"]
        except Exception as e:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))


def norm(s):
    s = (s or "").lower().replace("ё", "е").replace("…", "")
    return re.sub(r"[\W_]+", "", s)


def all_titles(m):
    out = []
    for key in ("titles", "alternativeNames"):
        out += [t["content"] for t in (m.get(key) or []) if t.get("content")]
    if m.get("originalName") and m["originalName"].get("content"):
        out.append(m["originalName"]["content"])
    return out


def ru_title(m):
    for t in m.get("titles") or []:
        if (t.get("lang") or "").upper() == "RU" and t.get("content"):
            return t["content"]
    ts = all_titles(m)
    return ts[0] if ts else m["slug"]


def pick(title, truncated, mangas):
    """Возвращает (manga|None, статус, список кандидатов)."""
    key = norm(title)
    if not key:
        return None, "empty", []
    exact = [m for m in mangas if any(norm(t) == key for t in all_titles(m))]
    if len(exact) == 1:
        return exact[0], "exact", exact
    if len(exact) > 1:
        return None, "ambiguous", exact
    if truncated:
        pref = [m for m in mangas if any(norm(t).startswith(key) for t in all_titles(m))]
        if len(pref) == 1:
            return pref[0], "prefix", pref
        if len(pref) > 1:
            return None, "ambiguous", pref
    return None, "notfound", mangas[:5]


def chapter_num(c):
    try:
        return float(c.get("number"))
    except Exception:
        return 0.0


def num_str(x):
    f = chapter_num({"number": x})
    return str(int(f)) if f == int(f) else str(f)


def pick_branch(chs):
    by = {}
    for c in chs:
        by.setdefault(c.get("branchId"), []).append(c)
    best = max(by.values(), key=len)
    seen, res = set(), []
    for c in sorted(best, key=lambda c: (chapter_num(c), c.get("createdAt") or "")):
        k = (chapter_num(c), c["id"])
        if k in seen:
            continue
        seen.add(k)
        res.append(c)
    return res


def to_ms(iso):
    try:
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
    except Exception:
        return 0


def load_cache():
    return json.load(open(CACHE_FILE, encoding="utf-8")) if os.path.exists(CACHE_FILE) else {}


def save_cache(c):
    json.dump(c, open(CACHE_FILE, "w", encoding="utf-8"), ensure_ascii=False)


def resolve(lib, api, overrides, limit, delay, fetch=gql):
    cache = load_cache()
    res = []
    items = lib[:limit] if limit else lib
    for i, it in enumerate(items, 1):
        q = overrides.get(it["title"], it["title"]).replace("…", "").strip()
        ck = "S|" + q
        if ck not in cache:
            d = fetch(api, "searchTachiyomiManga", Q_SEARCH, {"query": q, "offset": 0})
            cache[ck] = d["mangaTachiyomiSearch"]["mangas"]
            time.sleep(delay)
        m, status, cands = pick(q, it["truncated"] and it["title"] not in overrides, cache[ck])
        if status == "ambiguous":
            # выбираем среди кандидатов тот, у кого число глав ближе всего к ReManga
            scored = []
            for cand in cands[:6]:
                ck2 = "C|" + cand["id"]
                if ck2 not in cache:
                    d = fetch(api, "fetchTachiyomiChapters", Q_CHAPTERS, {"mangaId": cand["id"]})
                    cache[ck2] = d["mangaTachiyomiChapters"]["chapters"]
                    time.sleep(delay)
                n = len(pick_branch(cache[ck2])) if cache[ck2] else 0
                if it["read"] > it["total"]:
                    ok = n >= it["read"]
                    score = 0
                else:
                    score = abs(n - it["total"]) / max(it["total"], 1)
                    ok = score <= 0.15 and n >= it["read"]
                if ok:
                    scored.append((score, cand))
            scored.sort(key=lambda x: x[0])
            if len(scored) == 1 or (len(scored) > 1 and scored[0][0] < scored[1][0] - 0.03):
                m, status = scored[0][1], "by_chapters"
        row = dict(it, status=status, manga=m, cands=cands, chapters=[])
        if m:
            ck2 = "C|" + m["id"]
            if ck2 not in cache:
                d = fetch(api, "fetchTachiyomiChapters", Q_CHAPTERS, {"mangaId": m["id"]})
                cache[ck2] = d["mangaTachiyomiChapters"]["chapters"]
                time.sleep(delay)
            row["chapters"] = pick_branch(cache[ck2])
        res.append(row)
        if i % 10 == 0:
            save_cache(cache)
            print(f"  {i}/{len(items)}", flush=True)
    save_cache(cache)
    return res


def build_db(db_path, rows, cats_order):
    c = sqlite3.connect(db_path)
    sid = c.execute("select id from Source where name='Senkuro'").fetchone()
    if not sid:
        sys.exit("В шаблоне нет источника Senkuro: установите его в Tachimanga и сделайте бэкап заново.")
    sid = sid[0]
    # убираем тестовые тайтлы из шаблона (id 1-3 - служебные заглушки направления чтения)
    ids = [r[0] for r in c.execute("select id from Manga where id>3")]
    for t, col in (("Chapter", "manga"), ("History", "manga_id"), ("Stats", "manga_id"),
                   ("CategoryManga", "manga"), ("MangaMeta", "manga_ref")):
        try:
            c.execute(f"delete from {t} where {col}>3")
        except sqlite3.OperationalError:
            pass
    try:
        c.execute("delete from Page")
    except sqlite3.OperationalError:
        pass
    c.execute("delete from Manga where id>3")
    c.execute("delete from CategoryManga")
    c.execute("delete from Category")
    now_s, now_ms = int(time.time()), int(time.time() * 1000)
    cat_id = {}
    for n, name in enumerate(cats_order):
        cur = c.execute('insert into Category(name,"order",is_default,uuid,create_at,update_at,is_delete,dirty,commit_id) '
                        'values(?,?,0,?,?,?,0,1,0)', (name, n + 1, str(uuid.uuid4()), now_ms, now_ms))
        cat_id[name] = cur.lastrowid
    added = 0
    for r in rows:
        m = r["manga"]
        if not m:
            continue
        url = f'{m["id"]},,{m["slug"]}'
        dup = c.execute("select id from Manga where url=? and source=?", (url, sid)).fetchone()
        if dup:
            mid = dup[0]
        else:
            cover = ((m.get("cover") or {}).get("original") or {}).get("url")
            cur = c.execute(
                "insert into Manga(url,title,initialized,status,thumbnail_url,thumbnail_url_last_fetched,in_library,"
                "default_category,in_library_at,source,last_fetched_at,chapters_last_fetched_at,update_strategy,"
                "last_download_at,create_at,update_at,dirty,commit_id,memo) "
                "values(?,?,0,0,?,0,1,0,?,?,0,?,'ALWAYS_UPDATE',0,0,?,1,0,'{}')",
                (url, ru_title(m), cover, now_s, sid, now_s, now_ms))
            mid = cur.lastrowid
            added += 1
            chs = r["chapters"]
            for idx, ch in enumerate(chs, 1):
                is_read = idx <= r["read"]
                vol = ch.get("volume") or 1
                name = f'{vol}. Глава {num_str(ch.get("number"))} {ch.get("name") or ""}'.strip()
                c.execute(
                    "insert into Chapter(url,name,date_upload,chapter_number,scanlator,read,bookmark,last_page_read,"
                    "last_read_at,fetched_at,source_order,real_url,is_downloaded,page_count,manga,create_at,update_at,"
                    "dirty,commit_id,memo) values(?,?,?,?,?,?,0,0,?,?,?,NULL,0,-1,?,0,?,?,0,'{}')",
                    (f'{m["id"]},,{m["slug"]},,{ch["id"]},,{ch["slug"]}', name, to_ms(ch.get("createdAt")),
                     chapter_num(ch), None, 1 if is_read else 0, now_s if is_read else 0, now_s, idx, mid,
                     now_ms if is_read else 0, 1 if is_read else 0))
        c.execute("insert into CategoryManga(category,manga) values(?,?)", (cat_id[r["category"]], mid))
    c.commit()
    c.execute("vacuum")
    c.close()
    return added


def pack(template, db_path, out):
    work = tempfile.mkdtemp()
    with zipfile.ZipFile(template) as z:
        z.extractall(work)
    inner = os.path.join(work, "inner")
    with zipfile.ZipFile(os.path.join(work, "contents.zip")) as z:
        z.extractall(inner)
    shutil.copy(db_path, os.path.join(inner, "tachimanga.db"))
    cz = os.path.join(work, "contents_new.zip")
    with zipfile.ZipFile(cz, "w", zipfile.ZIP_DEFLATED) as z:
        for root, _, files in os.walk(inner):
            for f in files:
                p = os.path.join(root, f)
                z.write(p, os.path.relpath(p, inner))
    data = open(cz, "rb").read()
    meta = json.load(open(os.path.join(work, "meta.json"), encoding="utf-8"))
    meta.update(size=len(data), checksum=hashlib.sha1(data).hexdigest(),
                createAt=int(time.time()), updateAt=int(time.time()),
                name=os.path.basename(out))
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("contents.zip", data)
        z.writestr("meta.json", json.dumps(meta, ensure_ascii=False, indent=2))
    shutil.rmtree(work)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", required=True)
    ap.add_argument("--library", default="library.json")
    ap.add_argument("--out", default="remanga_library.tmb")
    ap.add_argument("--limit", type=int, default=0, help="обработать только первые N тайтлов (проба)")
    ap.add_argument("--api", default="https://api.senkuro.me/graphql")
    ap.add_argument("--delay", type=float, default=0.3)
    ap.add_argument("--overrides", default="overrides.csv")
    a = ap.parse_args()

    lib = json.load(open(a.library, encoding="utf-8"))
    overrides = {}
    if os.path.exists(a.overrides):
        for row in csv.reader(open(a.overrides, encoding="utf-8-sig"), delimiter=";"):
            if len(row) >= 2:
                overrides[row[0].strip()] = row[1].strip()
    cats = list(dict.fromkeys(x["category"] for x in lib))
    rows = resolve(lib, a.api, overrides, a.limit, a.delay)

    work = tempfile.mkdtemp()
    with zipfile.ZipFile(a.template) as z:
        z.extractall(work)
    with zipfile.ZipFile(os.path.join(work, "contents.zip")) as z:
        z.extract("tachimanga.db", work)
    db = os.path.join(work, "tachimanga.db")
    added = build_db(db, rows, cats)
    pack(a.template, db, a.out)

    with open("report.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["категория", "название ReManga", "прочитано", "всего(ReManga)", "статус", "найдено в Senkuro",
                    "глав в Senkuro", "кандидаты"])
        for r in rows:
            m = r["manga"]
            w.writerow([r["category"], r["title"], r["read"], r["total"], r["status"],
                        ru_title(m) if m else "", len(r["chapters"]),
                        " | ".join(ru_title(x) for x in r["cands"][:5]) if not m else ""])
    ok = sum(1 for r in rows if r["manga"])
    print(f"Готово: найдено {ok} из {len(rows)}, добавлено в бэкап {added}. Файл: {a.out}. Отчёт: report.csv")


if __name__ == "__main__":
    main()

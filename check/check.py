#!/usr/bin/env python3
"""Independent read-only checker for OH SHI (https://ohshi.lpbangun.workers.dev).

Reads the site's public exports/API and the public ATS boards. Never writes to the site.
Modes (argv): jobs, recall, zero, monitor. Output: results/<mode>-<utc>.json
"""
import concurrent.futures as cf
import datetime as dt
import html
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

SITE = os.environ.get("OHSHI_BASE", "https://ohshi.lpbangun.workers.dev")
UA = "ohshi-independent-checker/1.0 (read-only verification; github.com/lpbangun/oh-shi)"
OUT = os.environ.get("OUT_DIR", "results")
NOW = dt.datetime.now(dt.timezone.utc)
STAMP = NOW.strftime("%Y%m%dT%H%M%SZ")


def get(url, timeout=30, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json, text/html;q=0.9"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read().decode("utf-8", "replace"), r.geturl()
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace") if e.fp else ""
            if e.code in (429, 500, 502, 503, 504) and i < tries - 1:
                time.sleep(2 * (i + 1)); last = (e.code, body, url); continue
            return e.code, body, url
        except Exception as e:  # network error
            last = (0, repr(e), url)
            time.sleep(2 * (i + 1))
    return last


def getj(url):
    s, b, u = get(url)
    try:
        return s, json.loads(b)
    except Exception:
        return s, None


def text(h):
    h = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", h or "", flags=re.S | re.I)
    h = re.sub(r"<[^>]+>", " ", html.unescape(h))
    return re.sub(r"\s+", " ", html.unescape(h)).strip()


# ---------------- site ----------------

def site_jobs(include_closed=True):
    s, b, _ = get(SITE + "/exports/jobs.jsonl", timeout=600)
    if s == 200:
        J = [json.loads(l) for l in b.splitlines() if l.strip()]
        cs, cov = getj(SITE + "/api/v1/coverage")
        want = ((cov or {}).get("data") or {}).get("verifiedOpenJobs")
        got = sum(1 for j in J if j.get("status") == "verified_open")
        if want is None or got >= want:
            return J
        print(f"jobs export incomplete: {got} open lines vs coverage {want}; using paginated API", flush=True)
    print(f"jobs export returned {s}; falling back to paginated /api/v1/jobs", flush=True)
    out = []
    for status in (["verified_open", "verified_closed"] if include_closed else ["verified_open"]):
        cur = None
        while True:
            url = SITE + f"/api/v1/jobs?limit=100&status={status}" + (f"&cursor={urllib.parse.quote(cur)}" if cur else "")
            st, d = getj(url)
            if st != 200 or not d:
                print("page failed", st, url, flush=True); break
            out += d["data"]
            cur = (d.get("page") or {}).get("next_cursor")
            if not cur or not d["data"]:
                break
    return out


def site_companies():
    s, b, _ = get(SITE + "/exports/companies.jsonl", timeout=60)
    assert s == 200, s
    return [json.loads(l) for l in b.splitlines() if l.strip()]


# ---------------- ATS boards ----------------
_board_cache = {}


def board(provider, slug):
    """Return list of normalized postings for a public board, or None if board not found."""
    key = (provider, slug.lower())
    if key in _board_cache:
        return _board_cache[key]
    res = None
    q = urllib.parse.quote(slug, safe="")
    if provider == "greenhouse":
        s, d = getj(f"https://boards-api.greenhouse.io/v1/boards/{q}/jobs?content=true")
        if s == 200 and d and "jobs" in d:
            res = [{
                "id": str(j["id"]), "title": j.get("title"), "url": j.get("absolute_url"),
                "location": (j.get("location") or {}).get("name"),
                "offices": [o.get("name") for o in j.get("offices") or []],
                "desc": text(j.get("content"))[:6000],
            } for j in d["jobs"]]
    elif provider == "ashby":
        s, d = getj(f"https://api.ashbyhq.com/posting-api/job-board/{q}?includeCompensation=false")
        if s == 200 and d and "jobs" in d:
            res = []
            for j in d["jobs"]:
                if j.get("isListed") is False:
                    continue
                addr = ((j.get("address") or {}).get("postalAddress") or {})
                res.append({
                    "id": j.get("id"), "title": j.get("title"), "url": j.get("jobUrl"),
                    "location": j.get("location"),
                    "secondary": [x.get("location") for x in j.get("secondaryLocations") or []],
                    "country": addr.get("addressCountry"), "region": addr.get("addressRegion"),
                    "isRemote": j.get("isRemote"), "workplaceType": j.get("workplaceType"),
                    "desc": (j.get("descriptionPlain") or text(j.get("descriptionHtml")))[:6000],
                })
    elif provider == "lever":
        s, d = getj(f"https://api.lever.co/v0/postings/{q}?mode=json")
        if s == 200 and isinstance(d, list):
            res = [{
                "id": j.get("id"), "title": j.get("text"), "url": j.get("hostedUrl"),
                "location": (j.get("categories") or {}).get("location"),
                "secondary": (j.get("categories") or {}).get("allLocations"),
                "country": j.get("country"), "workplaceType": j.get("workplaceType"),
                "desc": (j.get("descriptionPlain") or "")[:4000] + " " + (j.get("additionalPlain") or "")[:2000],
            } for j in d]
    _board_cache[key] = res
    return res


US_STATES = ("alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas "
             "kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada new hampshire "
             "new jersey new mexico new york north carolina north dakota ohio oklahoma oregon pennsylvania rhode island south carolina "
             "south dakota tennessee texas utah vermont virginia washington west virginia wisconsin wyoming").split(" ")
US_CITIES = ["san francisco", "new york", "nyc", "los angeles", "seattle", "boston", "austin", "chicago", "denver", "palo alto",
             "mountain view", "menlo park", "san jose", "sunnyvale", "oakland", "brooklyn", "atlanta", "miami", "dallas", "houston",
             "washington, dc", "washington dc", "d.c.", "san diego", "redwood city", "san mateo", "berkeley", "pittsburgh",
             "philadelphia", "portland", "salt lake", "boulder", "costa mesa", "irvine", "el segundo", "playa vista", "santa monica",
             "arlington", "reston", "raleigh", "durham", "nashville", "minneapolis", "detroit", "phoenix", "columbus", "baltimore",
             "cambridge, ma", "somerville", "south san francisco", "hawthorne", "long beach", "huntsville", "north kingstown", "bay area",
             "silicon valley", "sf"]
CA_CITIES = ["toronto", "vancouver", "montreal", "montréal", "ottawa", "calgary", "waterloo", "kitchener", "edmonton", "ontario",
             "quebec", "british columbia", "alberta", "canada"]
US_CODES = re.compile(r"(,|\s)\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b")
NON_NA = ["london", "united kingdom", "uk", "dublin", "ireland", "berlin", "germany", "paris", "france", "amsterdam", "netherlands",
          "india", "bangalore", "bengaluru", "hyderabad", "singapore", "tokyo", "japan", "sydney", "australia", "melbourne", "mexico",
          "brazil", "são paulo", "sao paulo", "spain", "madrid", "barcelona", "poland", "warsaw", "israel", "tel aviv", "zurich",
          "switzerland", "stockholm", "sweden", "copenhagen", "denmark", "emea", "apac", "europe", "latam", "korea", "seoul", "taiwan",
          "philippines", "argentina", "colombia", "chile", "portugal", "lisbon", "italy", "milan", "belgium", "estonia", "romania",
          "ukraine", "serbia", "czech", "prague", "nigeria", "kenya", "south africa", "dubai", "uae", "vietnam", "indonesia", "lagos",
          "munich", "hong kong", "china", "shanghai", "beijing", "new zealand", "auckland", "pakistan", "turkey", "egypt"]


def classify_loc(*parts):
    """Heuristic: 'US', 'CA', 'US+CA', 'remote-unspecified', 'non-NA', 'mixed', 'unknown'."""
    s = " | ".join(p for p in (" | ".join(x) if isinstance(x, list) else (x or "") for x in parts) if p)
    low = s.lower()
    us = bool(re.search(r"\b(united states|usa|u\.s\.|us|america|amer)\b", low)) or any(re.search(r"\b" + re.escape(c) + r"\b", low) for c in US_CITIES) \
        or any(re.search(r"\b" + re.escape(st) + r"\b", low) for st in US_STATES) or bool(US_CODES.search(s))
    ca = any(re.search(r"\b" + re.escape(c) + r"\b", low) for c in CA_CITIES) or bool(re.search(r"\bcan\b|, bc\b|, on\b|, qc\b", low))
    non = any(re.search(r"\b" + re.escape(c) + r"\b", low) for c in NON_NA)
    if (us or ca) and non:
        return "mixed"
    if us and ca:
        return "US+CA"
    if us:
        return "US"
    if ca:
        return "CA"
    if non:
        return "non-NA"
    if "remote" in low or "anywhere" in low:
        return "remote-unspecified"
    return "unknown"


def na_ok(cls):
    return cls in ("US", "CA", "US+CA", "mixed")


def norm_title(t):
    return re.sub(r"[^a-z0-9]+", " ", (t or "").lower()).strip()


# ---------------- posting liveness ----------------

def posting_live(job):
    """Check one site job against its source. Returns dict with live True/False/None + evidence."""
    prov = job.get("provider")
    sid = job.get("sourceId") or ""
    slug = sid.split(":", 1)[1] if ":" in sid else ""
    ext = str(job.get("externalId") or "")
    ev = {"provider": prov, "slug": slug, "externalId": ext}
    if prov in ("greenhouse", "ashby", "lever"):
        b = board(prov, slug)
        if b is None:
            ev["board"] = "board_not_found"
            # fall back to the posting URL itself
        else:
            ev["boardSize"] = len(b)
            hit = next((p for p in b if str(p["id"]) == ext), None)
            if hit:
                ev.update(live=True, method="board_api_id", posting=hit)
                return ev
            # second chance: direct per-posting endpoints
            if prov == "greenhouse":
                s, d = getj(f"https://boards-api.greenhouse.io/v1/boards/{urllib.parse.quote(slug)}/jobs/{ext}")
                ev["directStatus"] = s
                if s == 200 and d and d.get("id"):
                    ev.update(live=True, method="gh_direct", posting={"title": d.get("title"), "location": (d.get("location") or {}).get("name"), "desc": text(d.get("content"))[:6000]})
                    return ev
            if prov == "lever":
                s, d = getj(f"https://api.lever.co/v0/postings/{urllib.parse.quote(slug)}/{ext}")
                ev["directStatus"] = s
                if s == 200 and d and d.get("id"):
                    ev.update(live=True, method="lever_direct", posting={"title": d.get("text"), "location": (d.get("categories") or {}).get("location"), "desc": (d.get("descriptionPlain") or "")[:6000]})
                    return ev
            ev.update(live=False, method="absent_from_board_api")
            return ev
    # structured / workable / unknown: fetch the canonical URL and look for the title
    url = job.get("canonicalUrl")
    s, body, final = get(url, timeout=30)
    t = norm_title(job.get("title"))
    bt = norm_title(text(body))
    ev.update(httpStatus=s, finalUrl=final, titleOnPage=bool(t and t in bt))
    if s == 200 and t and t in bt:
        ev.update(live=True, method="page_title_match", posting={"desc": text(body)[:6000]})
    elif s in (404, 410):
        ev.update(live=False, method="page_404")
    else:
        ev.update(live=None, method="page_inconclusive")
    return ev


def mode_jobs(n_live=30, n_loc=50, n_closed=20, seed=None):
    seed = seed if seed is not None else int(NOW.timestamp())
    rng = random.Random(seed)
    J = site_jobs()
    O = [j for j in J if j["status"] == "verified_open"]
    C = [j for j in J if j["status"] != "verified_open"]
    # duplicates over ALL open jobs
    from collections import Counter, defaultdict
    dup_url = [k for k, v in Counter(j["canonicalUrl"] for j in O).items() if v > 1]
    dup_ext = [k for k, v in Counter((j["sourceId"], str(j["externalId"])) for j in O).items() if v > 1]
    g = defaultdict(list)
    for j in O:
        g[(j["companyId"], norm_title(j["title"]), (j["location"] or "").lower().strip())].append(j["id"])
    dup_ctl = {"|".join(k): v for k, v in g.items() if len(v) > 1}
    sample = rng.sample(O, min(n_loc, len(O)))  # first n_live used for criterion b, all n_loc for d
    closed_sample = rng.sample(C, min(n_closed, len(C)))
    with cf.ThreadPoolExecutor(8) as ex:
        ev_open = list(ex.map(posting_live, sample))
        ev_closed = list(ex.map(posting_live, closed_sample))
    rows = []
    for i, (j, ev) in enumerate(zip(sample, ev_open)):
        p = ev.get("posting") or {}
        rows.append({
            "i": i, "inLiveSample": i < n_live, "id": j["id"], "company": j["company"]["name"], "title": j["title"],
            "canonicalUrl": j["canonicalUrl"], "siteLocation": j["location"], "siteRemote": j["remoteStatus"],
            "lastVerifiedAt": j["lastVerifiedAt"], "firstSeenAt": j["firstSeenAt"],
            "live": ev.get("live"), "method": ev.get("method"), "evidence": {k: v for k, v in ev.items() if k != "posting"},
            "postingLocation": {k: p.get(k) for k in ("location", "secondary", "offices", "country", "region", "isRemote", "workplaceType") if p.get(k) is not None},
            "postingLocClass": classify_loc(p.get("location"), p.get("secondary"), p.get("offices"), p.get("country")) if p else None,
            "descLocationSnippets": loc_snips(p.get("desc") or ""),
        })
    crow = []
    for j, ev in zip(closed_sample, ev_closed):
        crow.append({"id": j["id"], "company": j["company"]["name"], "title": j["title"], "canonicalUrl": j["canonicalUrl"],
                     "closedAt": j.get("closedAt"), "lastSeenAt": j.get("lastSeenAt"), "liveAtSource": ev.get("live"), "method": ev.get("method")})
    live_rows = [r for r in rows if r["inLiveSample"]]
    res = {
        "mode": "jobs", "at": NOW.isoformat(), "seed": seed, "openJobs": len(O), "closedJobs": len(C),
        "duplicates": {"canonicalUrl": dup_url, "sourceExternalId": dup_ext, "companyTitleLocation": dup_ctl},
        "liveSummary": {"n": len(live_rows), "live": sum(r["live"] is True for r in live_rows),
                        "gone": sum(r["live"] is False for r in live_rows), "inconclusive": sum(r["live"] is None for r in live_rows)},
        "closedSummary": {"n": len(crow), "stillLiveAtSource": sum(r["liveAtSource"] is True for r in crow)},
        "open": rows, "closed": crow,
    }
    return res


LOC_RE = re.compile(r"[^.]{0,120}\b(remote|hybrid|on-?site|in-office|office|based in|located in|location|eligible to work|authorized to work|work authorization|time ?zone|united states|u\.s\.|usa|canada|europe|emea|uk|london)\b[^.]{0,160}", re.I)


def loc_snips(desc):
    out = []
    for m in LOC_RE.finditer(desc or ""):
        s = m.group(0).strip()
        if s not in out:
            out.append(s)
        if len(out) >= 6:
            break
    return out


# ---------------- recall ----------------

def parse_prereg(path):
    items = []
    for line in open(path, encoding="utf-8"):
        m = re.match(r"\s*(\d+)\.\s+(.+?)\s*\|\s*(.+)$", line)
        if m:
            items.append({"rank": int(m.group(1)), "name": m.group(2).strip(), "slugs": [s.strip() for s in m.group(3).split(",")]})
    return items


def resolve_board(item):
    found = []
    for slug in item["slugs"]:
        for prov in ("ashby", "greenhouse", "lever"):
            b = board(prov, slug)
            if b:  # non-empty
                found.append((prov, slug, b))
    if not found:
        return None
    # choose the board with most postings
    return max(found, key=lambda x: len(x[2]))


def mode_recall(prereg="prereg/recall-sample.md", want=30):
    items = parse_prereg(prereg)
    J = site_jobs(include_closed=False)
    O = [j for j in J if j["status"] == "verified_open"]
    by_ext = {str(j["externalId"]): j for j in O}
    by_url = {(j["canonicalUrl"] or "").rstrip("/").lower(): j for j in O}
    with cf.ThreadPoolExecutor(6) as ex:
        resolved = list(ex.map(resolve_board, items))
    rows, used = [], 0
    for it, r in zip(items, resolved):
        row = {"rank": it["rank"], "name": it["name"]}
        if not r:
            row.update(status="no_board_found"); rows.append(row); continue
        prov, slug, b = r
        na = [p for p in b if na_ok(classify_loc(p.get("location"), p.get("secondary"), p.get("offices"), p.get("country")))]
        row.update(provider=prov, slug=slug, boardTotal=len(b), naJobs=len(na))
        if not na:
            row.update(status="no_na_jobs"); rows.append(row); continue
        if used >= want:
            row.update(status="spare_not_used"); rows.append(row); continue
        used += 1
        site_co = {j["companyId"] for j in O if (j.get("sourceId") or "").lower() == f"{prov}:{slug}".lower()}
        hits, missing = 0, []
        for p in na:
            j = by_ext.get(str(p["id"])) or by_url.get((p.get("url") or "").rstrip("/").lower())
            if j:
                hits += 1
            else:
                missing.append({"title": p["title"], "url": p.get("url"), "location": p.get("location")})
        row.update(status="counted", onSite=hits, recall=round(hits / len(na), 3), siteCompanyIds=sorted(site_co), missingSample=missing[:5])
        rows.append(row)
    counted = [r for r in rows if r["status"] == "counted"]
    tot_na = sum(r["naJobs"] for r in counted)
    tot_hit = sum(r["onSite"] for r in counted)
    return {"mode": "recall", "at": NOW.isoformat(), "companiesCounted": len(counted),
            "pooledRecall": round(tot_hit / tot_na, 3) if tot_na else None, "naJobs": tot_na, "onSite": tot_hit,
            "meanCompanyRecall": round(sum(r["recall"] for r in counted) / len(counted), 3) if counted else None,
            "companiesWithZeroOnSite": sum(1 for r in counted if r["onSite"] == 0),
            "classifierNote": "US/CA judged by a location-string heuristic (classify_loc) on the board's own location fields.",
            "rows": rows}


# ---------------- zero-job companies ----------------

def guess_boards(c):
    slugs = set()
    cu = (c.get("careersUrl") or "")
    m = re.search(r"(?:jobs\.ashbyhq\.com|boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co)/([^/?#]+)", cu)
    if m:
        slugs.add(m.group(1))
    slugs.add(c.get("slug") or "")
    dom = (c.get("domain") or "").split(".")[0]
    slugs.add(dom)
    slugs.add(re.sub(r"[^a-z0-9]", "", (c.get("name") or "").lower()))
    return [s for s in slugs if s]


def mode_zero():
    C = site_companies()
    zero = [c for c in C if (c.get("openJobCount") or 0) == 0]

    def chk(c):
        out = {"slug": c["slug"], "name": c["name"], "domain": c.get("domain"), "careersUrl": c.get("careersUrl"), "boards": []}
        for s in guess_boards(c):
            for prov in ("ashby", "greenhouse", "lever"):
                b = board(prov, s)
                if b:
                    na = [p for p in b if na_ok(classify_loc(p.get("location"), p.get("secondary"), p.get("offices"), p.get("country")))]
                    out["boards"].append({"provider": prov, "slug": s, "total": len(b), "naJobs": len(na), "example": (na or b)[0].get("url")})
        out["liveNaJobsElsewhere"] = max([x["naJobs"] for x in out["boards"]] or [0])
        out["liveAnyJobsElsewhere"] = max([x["total"] for x in out["boards"]] or [0])
        # careers page fallback if no ATS board found
        if not out["boards"] and c.get("careersUrl"):
            s, body, final = get(c["careersUrl"], timeout=30)
            out["careersPage"] = {"status": s, "finalUrl": final, "mentionsJobs": bool(re.search(r"open (roles|positions)|apply now|job openings|we're hiring", text(body), re.I))}
        return out

    with cf.ThreadPoolExecutor(6) as ex:
        rows = list(ex.map(chk, zero))
    bad = [r for r in rows if r["liveNaJobsElsewhere"] > 0]
    return {"mode": "zero", "at": NOW.isoformat(), "companies": len(C), "zeroJobCompanies": len(zero),
            "zeroButLiveNaElsewhere": len(bad), "share": round(len(bad) / len(zero), 3) if zero else None, "rows": rows}


# ---------------- monitor ----------------

def mode_monitor(minutes=340, every=10):
    end = time.time() + minutes * 60
    snaps = []
    path = os.path.join(OUT, f"monitor-{STAMP}.jsonl")
    os.makedirs(OUT, exist_ok=True)
    while True:
        t = dt.datetime.now(dt.timezone.utc).isoformat()
        s, d = getj(SITE + "/api/v1/coverage")
        row = {"at": t, "status": s}
        if d and "data" in d:
            x = d["data"]
            row.update(deployed_sha=d.get("deployed_sha"), lastCanonicalRefresh=x.get("lastCanonicalRefresh"), lastDiscoveryRun=x.get("lastDiscoveryRun"),
                       verifiedOpenJobs=x.get("verifiedOpenJobs"), sourceCoverage=x.get("sourceCoverage"),
                       tooManySubrequests=sum("Too many subrequests" in (f.get("lastError") or "") for f in x.get("sourceFailures") or []),
                       failures=[{k: f.get(k) for k in ("sourceId", "lastError", "consecutiveFailures", "lastSuccessfulAt")} for f in x.get("sourceFailures") or []])
        with open(path, "a") as fh:
            fh.write(json.dumps(row) + "\n")
        print(json.dumps({k: row.get(k) for k in ("at", "lastCanonicalRefresh", "verifiedOpenJobs", "sourceCoverage", "tooManySubrequests")}), flush=True)
        if time.time() + every * 60 > end:
            break
        time.sleep(every * 60)
    return None


def freshness():
    """Per-source freshness from the public export (computed at check time)."""
    J = site_jobs()
    from collections import defaultdict
    by = defaultdict(list)
    for j in J:
        if j["status"] == "verified_open":
            by[j["sourceId"]].append(j["lastVerifiedAt"])
    rows = []
    for s, l in by.items():
        last = max(l)
        age = (NOW - dt.datetime.fromisoformat(last.replace("Z", "+00:00"))).total_seconds() / 3600
        rows.append({"sourceId": s, "openJobs": len(l), "lastVerifiedAt": last, "ageHours": round(age, 2)})
    rows.sort(key=lambda r: -r["ageHours"])
    return {"mode": "freshness", "at": NOW.isoformat(), "sources": len(rows),
            "newestAgeHours": min(r["ageHours"] for r in rows), "over4_5h": sum(r["ageHours"] > 4.5 for r in rows),
            "openJobsInSourcesOver4_5h": sum(r["openJobs"] for r in rows if r["ageHours"] > 4.5), "rows": rows}


def main():
    modes = sys.argv[1:] or ["jobs"]
    os.makedirs(OUT, exist_ok=True)
    for m in modes:
        name, _, arg = m.partition("=")
        if name == "monitor":
            mode_monitor(minutes=int(arg or 340))
            continue
        fn = {"jobs": lambda: mode_jobs(seed=int(arg) if arg else None), "recall": mode_recall, "zero": mode_zero, "freshness": freshness}[name]
        res = fn()
        p = os.path.join(OUT, f"{name}-{STAMP}.json")
        with open(p, "w") as fh:
            json.dump(res, fh, indent=1)
        print(name, json.dumps({k: v for k, v in res.items() if not isinstance(v, (list, dict)) or k.endswith("Summary")}), flush=True)


if __name__ == "__main__":
    main()

"""Past H-1B sponsorship per employer web domain, from two public US government sources.

Labor Department: H-1B requests, with the contact email that ties a legal name
("Echeneidae Inc.") to a web domain ("remoracarbon.com"). Immigration agency:
approved petitions, joined on the legal name and the last 4 digits of the tax id.
Only the domain, the legal name, counts and dates are kept; no email or person.

  python build_h1b.py build <work dir>     download and write data/h1b-sponsors.jsonl.gz (needs python-calamine)
  python build_h1b.py send                 send it to OH_SHI_BASE_URL with OH_SHI_INGEST_TOKEN

New files come out about every quarter. Run both again then.
"""
import collections, csv, datetime, gzip, json, os, re, subprocess, sys, urllib.parse, urllib.request
from concurrent.futures import ProcessPoolExecutor

PAGE = "https://www.dol.gov/agencies/eta/foreign-labor/performance"
APPROVALS = "https://bigdataanalyticspub-sb.uscis.dhs.gov/views/H1BEmployerDataHub-Final/H1BPublic.csv?Fiscal%20Year%20%20%20={year}"
COLUMNS = ["CASE_STATUS", "DECISION_DATE", "VISA_CLASS", "EMPLOYER_NAME", "EMPLOYER_FEIN", "EMPLOYER_POC_EMAIL"]
CERTIFIED = {"Certified", "Certified - Withdrawn"}
# Private mail and no-answers belong to nobody's company.
SHARED = {"gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "aol.com", "icloud.com", "me.com", "msn.com", "live.com",
          "sbcglobal.net", "comcast.net", "att.net", "verizon.net", "vfemail.net", "protonmail.com", "proton.me", "ymail.com", "mac.com", "qq.com", "163.com"}
MAX_TAX_IDS = 5  # More employers than this behind one domain: a law firm, an agency or a group.
SUFFIXES = {"inc", "incorporated", "llc", "corp", "corporation", "co", "company", "ltd", "limited", "pbc", "lp"}

HERE = os.path.dirname(os.path.abspath(__file__))
REVIEWED = os.path.join(HERE, "reviewed.json")
OUTPUT = os.path.join(HERE, "..", "..", "data", "h1b-sponsors.jsonl.gz")


def fetch(url, path):
    if not os.path.exists(path):
        subprocess.run(["curl", "-fsSL", "--retry", "3", "--max-time", "600", "-o", path + ".part", url], check=True)
        os.rename(path + ".part", path)
    return path


def read_requests(path):
    from python_calamine import load_workbook
    rows = load_workbook(path).get_sheet_by_index(0).iter_rows()
    header = list(next(rows))
    index = [header.index(name) for name in COLUMNS]  # Fails loudly if the layout changes.
    kept = []
    for row in rows:
        status, decided, visa, name, tax_id, email = (str(row[i]).strip() for i in index)
        if visa == "H-1B" and status in CERTIFIED:
            kept.append((decided[:10], name, re.sub(r"\D", "", tax_id), email.lower().rpartition("@")[2].strip(" .>")))
    return kept


def key(name):
    """'Ramp Business Corp.' and 'RAMP BUSINESS CORPORATION' are the same employer."""
    words = re.sub(r"[^a-z0-9 ]", "", name.lower().replace("-", " ").replace(".", " ")).split()
    while len(words) > 1 and words[-1] in SUFFIXES:
        words.pop()
    return "".join(words)[:12]


def read_approvals(path, year):
    found = collections.Counter()
    with open(path, encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source, skipinitialspace=True):
            row = {(name or "").strip(): value for name, value in row.items()}
            if row["Fiscal Year"].strip() != str(year):
                raise SystemExit(f"{path}: expected fiscal year {year}, got {row['Fiscal Year']!r}")
            tax = (row["Tax ID"] or "").strip()
            if tax and row["Measure Names"].endswith("Approval"):
                found[(tax.zfill(4), key(row["Employer (Petitioner) Name"]))] += int(row["Measure Values"].replace(",", "") or 0)
    return year, +found


def build(work):
    os.makedirs(work, exist_ok=True)
    page = open(fetch(PAGE, os.path.join(work, "page.html")), encoding="utf-8", errors="replace").read()
    links = {}
    for link, year, quarter in re.findall(r'href="([^"]*LCA_Disclosure_Data_FY(\d{4})_Q(\d)\.xlsx)"', page):
        links[(int(year), int(quarter))] = urllib.parse.urljoin(PAGE, link)
    latest = max(links)[0]
    years = (latest - 1, latest)
    files = [fetch(links[period], os.path.join(work, f"requests-{period[0]}-q{period[1]}.xlsx")) for period in sorted(links) if period[0] in years]
    exports = [(fetch(APPROVALS.format(year=year), os.path.join(work, f"approvals-{year}.csv")), year) for year in years]

    with ProcessPoolExecutor(3) as pool:
        approvals = dict(pool.map(read_approvals, *zip(*exports)))
        requests = [row for part in pool.map(read_requests, files) for row in part]
    reviewed = {re.sub(r"\D", "", item["tax_id"]): item["domain"] for item in json.load(open(REVIEWED))}

    by_domain, names = collections.defaultdict(list), collections.defaultdict(set)
    for row in requests:
        decided, name, tax_id, domain = row
        names[tax_id].add(name)
        for owner in {domain, reviewed.get(tax_id)} - {None}:
            if "." in owner and owner not in SHARED:
                by_domain[owner].append(row)

    written = 0
    with gzip.open(OUTPUT, "wt", encoding="utf-8") as target:
        for domain, rows in sorted(by_domain.items()):
            tax_ids = {row[2] for row in rows}
            if len(tax_ids) > MAX_TAX_IDS:
                continue
            employers = {(tax_id[-4:], key(name)) for tax_id in tax_ids if tax_id for name in names[tax_id]}
            approved = {year: sum(approvals[year][employer] for employer in employers) for year in years}
            decided, name = max(rows)[:2]
            target.write(json.dumps({
                "domain": domain, "employer": name, "requests": len(rows), "last_request": decided,
                "approved": sum(approved.values()), "last_approved_year": max((year for year in years if approved[year]), default=None),
                "from_year": years[0], "to_year": years[1],
            }) + "\n")
            written += 1
    print(f"{len(requests)} certified H-1B requests, {written} domains, fiscal years {years[0]}-{years[1]}")


def send():
    with gzip.open(OUTPUT, "rt", encoding="utf-8") as source:
        rows = [json.loads(line) for line in source]
    if len(rows) < 20_000:
        raise SystemExit(f"Only {len(rows)} domains; expected about 70,000. Nothing sent.")
    run = datetime.datetime.now(datetime.timezone.utc).isoformat()
    for start in range(0, len(rows), 2_000):
        post({"run": run, "sponsors": rows[start:start + 2_000]})
    # US fiscal years start on 1 October of the year before.
    period = f"US government records, October {rows[0]['from_year'] - 1} to {datetime.date.fromisoformat(max(row['last_request'] for row in rows)):%B %Y}"
    print(post({"run": run, "complete": True, "expected": len(rows), "period": period}))


def post(body):
    request = urllib.request.Request(os.environ["OH_SHI_BASE_URL"].rstrip("/") + "/api/internal/h1b-sponsors", json.dumps(body).encode(),
                                     {"Content-Type": "application/json", "Authorization": "Bearer " + os.environ["OH_SHI_INGEST_TOKEN"], "User-Agent": "oh-shi-h1b"})
    with urllib.request.urlopen(request, timeout=120) as answer:
        return json.load(answer)


if __name__ == "__main__":
    {"build": build, "send": send}[sys.argv[1]](*sys.argv[2:])

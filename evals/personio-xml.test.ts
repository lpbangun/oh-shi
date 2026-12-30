import assert from "node:assert/strict";
import test from "node:test";
import { parsePersonioPositions } from "../lib/personio-xml";

const incomplete = /personio returned an incomplete payload/;

test("a normal Personio feed keeps every published position field", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<workzag-jobs>
  <position>
    <id>31415</id>
    <subcompany>Fablewick Systems</subcompany>
    <office>Mapleford, Canada</office>
    <department>Engineering</department>
    <recruitingCategory>Product Engineering</recruitingCategory>
    <name>Staff Platform Engineer</name>
    <jobDescriptions>
      <jobDescription>
        <name>About the role</name>
        <value><![CDATA[<p>Build &amp; operate reliable services.</p>]]></value>
      </jobDescription>
      <jobDescription>
        <name>What you bring</name>
        <value>Five years with TypeScript &amp; SQL.</value>
      </jobDescription>
    </jobDescriptions>
    <employmentType>permanent</employmentType>
    <seniority>Experienced</seniority>
    <schedule>full-time</schedule>
    <yearsOfExperience>5</yearsOfExperience>
    <keywords>platform, backend</keywords>
    <occupation>Engineering</occupation>
    <occupationCategory>Technology</occupationCategory>
    <createdAt>2026-11-05T09:30:00+00:00</createdAt>
    <salaryInformation>
      <min>145000</min>
      <max>175000</max>
      <currencyCode>CAD</currencyCode>
      <currencySymbol>CA$</currencySymbol>
      <type>yearly</type>
    </salaryInformation>
  </position>
</workzag-jobs>`;
  assert.deepEqual(parsePersonioPositions(xml), [{
    id: "31415",
    subcompany: "Fablewick Systems",
    office: "Mapleford, Canada",
    department: "Engineering",
    title: "Staff Platform Engineer",
    descriptions: [
      "<p>Build &amp; operate reliable services.</p>",
      "Five years with TypeScript & SQL.",
    ],
    employmentType: "permanent",
    schedule: "full-time",
    createdAt: "2026-11-05T09:30:00+00:00",
    salary: {
      min: "145000",
      max: "175000",
      currencyCode: "CAD",
      currencySymbol: "CA$",
      type: "yearly",
    },
  }]);
});

test("an empty Personio feed is a valid empty list", () => {
  assert.deepEqual(parsePersonioPositions(`\uFEFF<workzag-jobs>\n  <!-- no open roles -->\n</workzag-jobs>`), []);
  assert.deepEqual(parsePersonioPositions(`<?xml version="1.0"?><workzag-jobs></workzag-jobs>`), []);
});

test("XML entities decode in text while CDATA stays literal", () => {
  const xml = `<workzag-jobs>
    <position>
      <id>2718</id>
      <office>Montr&#233;al</office>
      <name>R&amp;D &lt;Lead&gt; &quot;Platform&quot; &apos;Team&apos; &#x1F527;</name>
      <jobDescriptions>
        <jobDescription>
          <name>Notes</name>
          <value><![CDATA[<p>Keep &amp; raw <tag> text</p>]]></value>
        </jobDescription>
        <jobDescription>
          <name>Extra</name>
          <value>Line &#65; and &#x42;</value>
        </jobDescription>
      </jobDescriptions>
    </position>
  </workzag-jobs>`;
  const [position] = parsePersonioPositions(xml);
  assert.equal(position.office, "Montréal");
  assert.equal(position.title, 'R&D <Lead> "Platform" \'Team\' 🔧');
  assert.deepEqual(position.descriptions, [
    "<p>Keep &amp; raw <tag> text</p>",
    "Line A and B",
  ]);
  assert.equal(position.salary, null);
});

test("broken or cut-off Personio XML is refused", () => {
  for (const xml of [
    "<workzag-jobs>",
    "<workzag-jobs><position><id>1</id></position>",
    "<workzag-jobs><position><id>1</id></position",
    "<workzag-jobs><!-- unfinished",
    "<workzag-jobs><![CDATA[unfinished",
    "<?xml",
    "<workzag-jobs></position></workzag-jobs>",
  ]) {
    assert.throws(() => parsePersonioPositions(xml), incomplete, xml);
  }
});

test("Personio XML refuses declarations, attributes, stray text and invalid entities", () => {
  const position = (office: string) => `<workzag-jobs><position>
    <id>1</id>
    <office>${office}</office>
    <name>Role</name>
    <jobDescriptions><jobDescription><name>N</name><value>V</value></jobDescription></jobDescriptions>
  </position></workzag-jobs>`;
  const cases: Array<[string, string]> = [
    ["a declaration or entity", `<!ENTITY x "y"><workzag-jobs />`],
    ["a root attribute", `<workzag-jobs lang="en" />`],
    ["an invalid element name", `<workzag-jobs><1bad /></workzag-jobs>`],
    ["text outside the root", `notes<workzag-jobs />`],
    ["multiple roots", `<workzag-jobs /><workzag-jobs />`],
    ["CDATA outside the root", `<![CDATA[notes]]><workzag-jobs />`],
    ["a processing instruction inside the root", `<workzag-jobs><?other x?></workzag-jobs>`],
    ["an unknown named entity", position("Montr&nbsp;al")],
    ["an invalid code point", position("&#x110000;")],
    ["a surrogate code point", position("&#xD800;")],
    ["a stray ampersand", position("A & B")],
  ];
  for (const [label, xml] of cases) {
    assert.throws(() => parsePersonioPositions(xml), incomplete, label);
  }
});

test("Personio position structure, ids and fields are checked strictly", () => {
  const descriptions = `<jobDescriptions><jobDescription><name>Role</name><value>Build things.</value></jobDescription></jobDescriptions>`;
  const position = (inner: string) => `<workzag-jobs><position>${inner}</position></workzag-jobs>`;
  const cases: Array<[string, string]> = [
    ["a wrong root element", `<jobs><position /></jobs>`],
    ["an unexpected root child", `<workzag-jobs><opening /></workzag-jobs>`],
    ["text inside the root", `<workzag-jobs>openings</workzag-jobs>`],
    ["a position with text", position(`notes<id>1</id><office>Mapleford</office><name>Role</name>${descriptions}`)],
    ["an unexpected position field", position(`<id>1</id><office>Mapleford</office><name>Role</name>${descriptions}<bonus>1</bonus>`)],
    ["a duplicate position field", position(`<id>1</id><office>Mapleford</office><name>Role</name><name>Other</name>${descriptions}`)],
    ["a missing id", position(`<office>Mapleford</office><name>Role</name>${descriptions}`)],
    ["a non-numeric id", position(`<id>abc</id><office>Mapleford</office><name>Role</name>${descriptions}`)],
    ["duplicate ids", `<workzag-jobs>${["Role", "Other"].map((name) => `<position><id>7</id><office>Mapleford</office><name>${name}</name>${descriptions}</position>`).join("")}</workzag-jobs>`],
    ["a missing office", position(`<id>1</id><name>Role</name>${descriptions}`)],
    ["an empty title", position(`<id>1</id><office>Mapleford</office><name> </name>${descriptions}`)],
    ["missing job descriptions", position(`<id>1</id><office>Mapleford</office><name>Role</name>`)],
    ["empty job descriptions", position(`<id>1</id><office>Mapleford</office><name>Role</name><jobDescriptions />`)],
    ["an unexpected description field", position(`<id>1</id><office>Mapleford</office><name>Role</name><jobDescriptions><jobDescription><name>N</name><value>V</value><extra>X</extra></jobDescription></jobDescriptions>`)],
    ["an empty description value", position(`<id>1</id><office>Mapleford</office><name>Role</name><jobDescriptions><jobDescription><name>N</name><value> </value></jobDescription></jobDescriptions>`)],
    ["an unexpected salary field", position(`<id>1</id><office>Mapleford</office><name>Role</name>${descriptions}<salaryInformation><min>1</min><bonus>2</bonus></salaryInformation>`)],
    ["salary text", position(`<id>1</id><office>Mapleford</office><name>Role</name>${descriptions}<salaryInformation>yearly</salaryInformation>`)],
  ];
  for (const [label, xml] of cases) {
    assert.throws(() => parsePersonioPositions(xml), incomplete, label);
  }
});

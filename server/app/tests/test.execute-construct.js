const { suite } = require('uvu');
const assert = require('uvu/assert');
const { Parser } = require('n3');

const constructor = require('../common/execute-construct.js');

const test = suite('execute-construct');

const EX = 'https://example.org/';

/** Parses N-Triples and returns them as sorted "s p o" strings for comparison */
function triplesOf(ntriples) {
  return new Parser({ format: 'N-Triples' }).parse(ntriples)
    .map(q => `${q.subject.id} ${q.predicate.id} ${q.object.id}`)
    .sort();
}

const data = [
  {
    '@id': `${EX}version`,
    '@type': [`${EX}Version`],
    [`${EX}title`]: [{ '@value': 'A "quoted" title\nwith a line break and a \\ backslash', '@language': 'en' }],
    [`${EX}size`]: [{ '@value': '42', '@type': 'http://www.w3.org/2001/XMLSchema#integer' }],
    [`${EX}label`]: [{ '@value': 'plain' }],
    [`${EX}distribution`]: [{ '@id': `${EX}part` }],
  },
  {
    '@id': `${EX}part`,
    '@type': [`${EX}Part`],
    [`${EX}file`]: [{ '@id': `${EX}file.ttl` }],
  },
  {
    '@id': `${EX}unrelated`,
    [`${EX}other`]: [{ '@value': 'not selected' }],
  },
];

test('executeConstruct returns the constructed triples as N-Triples', async () => {
  const query = `
    PREFIX ex: <${EX}>
    CONSTRUCT { ?v ?p ?o . ?part ex:file ?file . }
    WHERE { ?v a ex:Version ; ?p ?o . OPTIONAL { ?v ex:distribution ?part . ?part ex:file ?file } }`;

  const triples = triplesOf(await constructor.executeConstruct(data, query));

  assert.equal(triples, [
    `${EX}part ${EX}file ${EX}file.ttl`,
    `${EX}version ${EX}distribution ${EX}part`,
    `${EX}version ${EX}label "plain"`,
    `${EX}version ${EX}size "42"^^http://www.w3.org/2001/XMLSchema#integer`,
    // n3 term ids hold the literal's raw value: real quotes, newline and backslash
    `${EX}version ${EX}title "A "quoted" title\nwith a line break and a \\ backslash"@en`,
    `${EX}version http://www.w3.org/1999/02/22-rdf-syntax-ns#type ${EX}Version`,
  ].sort());
});

test('executeConstruct returns an empty string when the query fails', async () => {
  assert.is(await constructor.executeConstruct(data, 'NOT SPARQL'), '');
});

test.run();

const { Store } = require('oxigraph');
const jsonld = require('jsonld');

const self = {};

/**
 * Runs a SPARQL CONSTRUCT query over JSON-LD data in a temporary in-memory store.
 * Named graphs in the data are queried as part of the default graph.
 * @param {*} data expanded or compacted JSON-LD
 * @param {string} query SPARQL CONSTRUCT query
 * @returns {Promise<string>} the constructed triples as N-Triples, or '' if anything fails
 */
self.executeConstruct = async function (data, query) {

  try {
    const nquads = await jsonld.toRDF(data, {
      format: 'application/n-quads', eventHandler: function (event) {
        console.log(event);
      }
    });

    const store = new Store();
    if (nquads.length > 0) {
      store.load(nquads, { format: 'application/n-quads' });
    }

    const quads = store.query(query, { use_default_graph_as_union: true });
    return self.convertToN3(quads);
  } catch (err) {
    console.log(err);
    return '';
  }
}

/**
 * Serializes CONSTRUCT results as N-Triples. oxigraph terms render themselves in
 * N-Triples syntax, including escaping, datatypes, language tags and blank nodes.
 */
self.convertToN3 = function (quads) {
  let triples = ``;

  for (const quad of quads) {
    triples += `${quad.subject.toString()} ${quad.predicate.toString()} ${quad.object.toString()} .\n`;
  }

  return triples;
}

module.exports = self

/** What a new Erden project starts with, for whoever has never seen one. */
import { ERDEN_SHAPES_SUFFIX } from './api.js';

const WORDS = (namespace: string) => `@prefix : <${namespace}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

# What your words mean. Change them to say what you mean by them.

:Customer a owl:Class ;
    rdfs:label "customer"@en ;
    rdfs:comment "Someone who has bought something from us."@en .

:ActiveCustomer a owl:Class ;
    rdfs:subClassOf :Customer ;
    rdfs:label "active customer"@en ;
    rdfs:comment "A customer who still buys from us."@en .

:daysSinceLastOrder a owl:DatatypeProperty ;
    rdfs:label "days since the last order"@en ;
    rdfs:domain :Customer ;
    rdfs:range xsd:integer .

# One made-up customer, so that the rule has something to check.

:acme a :ActiveCustomer ;
    rdfs:label "Acme" ;
    :daysSinceLastOrder 12 .
`;

const RULES = (namespace: string) => `@prefix : <${namespace}> .
@prefix sh: <http://www.w3.org/ns/shacl#> .

# What has to be true. A check of the project says where it isn't.

:ActiveCustomerRule a sh:NodeShape ;
    sh:targetClass :ActiveCustomer ;
    sh:property [
        sh:path :daysSinceLastOrder ;
        sh:minCount 1 ;
        sh:maxInclusive 90 ;
        sh:message "An active customer has a last order, at most 90 days ago."
    ] .
`;

/** What an “active customer” is, and a rule that holds it to that. */
export const erdenExample = (namespace: string): Record<string, string> => ({
    'customers.ttl': WORDS(namespace),
    'customers.shapes.ttl': RULES(namespace),
});

/** An address for a new project's words: on `host`, named after the project, and in none of `taken`. */
export function suggestedNamespace(host: string, name: string, taken: readonly string[] = []) {
    const slug =
        name
            .normalize('NFKD')
            .toLowerCase()
            .replace(/\p{M}+/gu, '')
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 60)
            .replace(/^-|-$/g, '') || 'project';
    const address = (n: number) => `https://${host}/erden/${slug}${n > 1 ? `-${n}` : ''}#`;
    let n = 1;
    while (taken.includes(address(n))) {
        n++;
    }
    return address(n);
}

/** What a new file starts with, so that the project's own words and the usual ones can be written short. */
export function startOf(path: string, namespace: string) {
    const usual = path.endsWith(ERDEN_SHAPES_SUFFIX)
        ? [['sh', 'http://www.w3.org/ns/shacl#']]
        : [
              ['owl', 'http://www.w3.org/2002/07/owl#'],
              ['rdfs', 'http://www.w3.org/2000/01/rdf-schema#'],
          ];
    return `${[['', namespace], ...usual].map(([prefix, iri]) => `@prefix ${prefix}: <${iri}> .\n`).join('')}\n`;
}

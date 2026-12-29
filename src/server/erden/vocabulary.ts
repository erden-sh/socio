/**
 * Socio's vocabulary for metrics, and the rules a metric follows, as the
 * Turtle a project is checked with. `metricsTurtle`
 * (`@socio/shared/metrics/turtle`) writes metrics in these terms.
 *
 * Every term has an `rdfs:label`: the rules take a term of this namespace
 * without one for a misspelling. Erden reads an undeclared property as a
 * note, and an undeclared class or value as just another name, and passes both.
 */

/** The vocabulary's namespace (`an:`), for good: files people downloaded name it. */
export const ANALYTICS_NAMESPACE = 'https://socio.sh/ontology/analytics#';

const PREFIXES = `@prefix an: <${ANALYTICS_NAMESPACE}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix sx: <https://erden.sh/o/erden/shapes#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;

export const ANALYTICS_VOCABULARY = `${PREFIXES}
<${ANALYTICS_NAMESPACE.slice(0, -1)}> a owl:Ontology ;
  rdfs:label "Metrics vocabulary" .

# What a number is, over time.

an:Metric a owl:Class ;
  rdfs:label "Metric" .

an:Flow a owl:Class ;
  rdfs:subClassOf an:Metric ;
  rdfs:label "Flow" ;
  rdfs:comment "Adds up over time: sales, refunds, sign-ups." .

an:Balance a owl:Class ;
  rdfs:subClassOf an:Metric ;
  rdfs:label "Balance" ;
  rdfs:comment "A level at a moment: open orders, stock, run rate. Never summed over time." .

an:DistinctCount a owl:Class ;
  rdfs:subClassOf an:Metric ;
  rdfs:label "Distinct count" ;
  rdfs:comment "Different customers, orders and so on. Counted again for each period: two months never add up." .

an:Ratio a owl:Class ;
  rdfs:subClassOf an:Metric ;
  rdfs:label "Ratio" ;
  rdfs:comment "One metric over another. Worked out again for each group, never averaged." .

an:MoneyMetric a owl:Class ;
  rdfs:subClassOf an:Metric ;
  rdfs:label "Money metric" ;
  rdfs:comment "A metric in a currency. Declaring the currency makes it one." .

# Which kind of money it is.

an:MoneyBasis a owl:Class ;
  rdfs:label "Money basis" .

an:RunRate a an:MoneyBasis ;
  rdfs:label "Run rate" ;
  rdfs:comment "What active subscriptions are worth, now." .

an:Pipeline a an:MoneyBasis ;
  rdfs:label "Pipeline" ;
  rdfs:comment "Deals that may still close." .

an:Booked a an:MoneyBasis ;
  rdfs:label "Booked" ;
  rdfs:comment "Orders agreed, paid or not." .

an:Billed a an:MoneyBasis ;
  rdfs:label "Billed" ;
  rdfs:comment "Invoices sent." .

an:Collected a an:MoneyBasis ;
  rdfs:label "Collected" ;
  rdfs:comment "Money received." .

# What is said of a metric.

an:meaning a owl:DatatypeProperty ;
  rdfs:label "meaning" ;
  rdfs:domain an:Metric ;
  rdfs:range xsd:string .

an:unit a owl:DatatypeProperty ;
  rdfs:label "unit" ;
  rdfs:comment "money, count, percent or number." ;
  rdfs:domain an:Metric ;
  rdfs:range xsd:string .

an:definition a owl:DatatypeProperty ;
  rdfs:label "definition" ;
  rdfs:comment "The query part, as Socio's JSON. Socio compiles it; nothing else runs it." ;
  rdfs:domain an:Metric ;
  rdfs:range xsd:string .

an:basis a owl:ObjectProperty ;
  rdfs:label "basis" ;
  rdfs:domain an:MoneyMetric ;
  rdfs:range an:MoneyBasis .

an:currency a owl:DatatypeProperty ;
  rdfs:label "currency" ;
  rdfs:domain an:MoneyMetric ;
  rdfs:range xsd:string .

an:minorUnits a owl:DatatypeProperty ;
  rdfs:label "minor units" ;
  rdfs:comment "Whether the figures are in the currency's minor units, such as cents." ;
  rdfs:domain an:MoneyMetric ;
  rdfs:range xsd:boolean .

an:numerator a owl:ObjectProperty ;
  rdfs:label "numerator" ;
  rdfs:domain an:Ratio ;
  rdfs:range an:Metric .

an:denominator a owl:ObjectProperty ;
  rdfs:label "denominator" ;
  rdfs:domain an:Ratio ;
  rdfs:range an:Metric .

an:comparedBecause a owl:DatatypeProperty ;
  rdfs:label "compared because" ;
  rdfs:comment "Why two kinds of money are compared on purpose, in the author's words." ;
  rdfs:domain an:Ratio ;
  rdfs:range xsd:string .
`;

/** One value of `path`, or `message`. */
const one = (path: string, message: string, more = '') => `sh:property [
    sh:path ${path} ;
    sh:minCount 1 ;
    sh:maxCount 1 ;${more}
    sh:message "${message}"
  ]`;

/** Text with something in it besides what JavaScript's `trim` takes off, as Socio's own checker reads it. */
const TEXT = String.raw`
    sh:pattern "[^\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]" ;`;

/** A ratio's parts are metrics of the other kinds. */
const PART = '\n    sh:not [ sh:class an:Ratio ] ;';

/**
 * A rule as a query for what breaks it. Each branch of a `UNION` starts from
 * `$this`: Erden works a branch out by itself, and one that doesn't pairs every
 * metric with every other, for each metric (500 of them took 15 seconds).
 * The `sx:selftestFixture` beside one is an example Erden can test it on.
 */
const query = (message: string, where: string) => `sh:sparql [
    a sh:SPARQLConstraint ;
    sh:message "${message}" ;
    sh:select """SELECT $this ?value WHERE {
      ${where.replace(/\ban:(\w+)/g, `<${ANALYTICS_NAMESPACE}$1>`).replaceAll('rdfs:label', '<http://www.w3.org/2000/01/rdf-schema#label>')}
    }"""
  ]`;

/**
 * Every rule looks at one metric and, for a ratio, its two parts: nothing else.
 * A publish relies on it, and checks only the drafts going live with the exact
 * versions they divide (`metric-check.ts`). For a rule that reads further, two
 * metrics alike, say, that check has to read further too.
 */
export const ANALYTICS_SHAPES = `${PREFIXES}
an:MetricShape a sh:NodeShape ;
  sh:targetClass an:Metric ;
  ${one('rdfs:label', 'Give the metric one name.', TEXT)} ;
  ${one('an:meaning', 'Say in one sentence what the metric measures.', TEXT)} ;
  ${one('an:unit', 'Declare the metric’s unit: money, count, percent or number.', '\n    sh:in ("money" "count" "percent" "number") ;')} ;
  ${one('an:definition', 'A metric has exactly one definition.', TEXT)} .

an:KindShape a sh:NodeShape ;
  sh:targetClass an:Metric ;
  sh:xone (
    [ sh:class an:Flow ] [ sh:class an:Balance ] [ sh:class an:DistinctCount ] [ sh:class an:Ratio ]
  ) ;
  sh:message "A metric is one of these: a flow, a balance, a distinct count or a ratio." .

an:KnownTermsShape a sh:NodeShape ;
  sx:selftestFixture "t:bad a an:Metric, an:Flowz ." ;
  sh:targetClass an:Metric ;
  ${query(
      'This uses a term the metrics vocabulary doesn’t have.',
      `{ $this ?property ?value } UNION { $this ?value ?object }
      FILTER(isIRI(?value) && STRSTARTS(STR(?value), "${ANALYTICS_NAMESPACE}"))
      FILTER NOT EXISTS { ?value rdfs:label ?label }`,
  )} .

an:MoneyShape a sh:NodeShape ;
  sh:targetClass an:MoneyMetric ;
  ${one(
      'an:basis',
      'Say which kind of money this is: run rate, pipeline, booked, billed or collected.',
      '\n    sh:in (an:RunRate an:Pipeline an:Booked an:Billed an:Collected) ;',
  )} ;
  ${one('an:currency', 'Declare one currency.', TEXT)} ;
  ${one('an:minorUnits', 'Say whether the figures are in minor units, such as cents.')} ;
  sh:property [
    sh:path an:unit ;
    sh:hasValue "money" ;
    sh:message "A metric with a currency is in money."
  ] .

an:MoneyUnitShape a sh:NodeShape ;
  sx:selftestFixture "t:bad a an:Metric ; an:unit \\"money\\" ." ;
  sh:targetClass an:Metric ;
  ${query('A metric in money declares its currency.', '$this an:unit "money" . FILTER NOT EXISTS { $this an:currency ?currency }')} .

an:RatioShape a sh:NodeShape ;
  sh:targetClass an:Ratio ;
  ${one('an:numerator', 'A ratio has one numerator, which isn’t a ratio.', PART)} ;
  ${one('an:denominator', 'A ratio has one denominator, which isn’t a ratio.', PART)} ;
  sh:property [
    sh:path an:comparedBecause ;
    sh:maxCount 1 ;${TEXT}
    sh:message "Say in words why the two are compared."
  ] .

an:SameCurrencyShape a sh:NodeShape ;
  sx:selftestFixture """t:bad a an:Ratio ; an:numerator t:a ; an:denominator t:b .
    t:a an:currency "USD" . t:b an:currency "EUR" .""" ;
  sh:targetClass an:Ratio ;
  ${query(
      'Both parts of a ratio must be in the same currency and unit.',
      `{ $this an:numerator ?a ; an:denominator ?b . ?a an:currency ?x . ?b an:currency ?value }
      UNION { $this an:numerator ?a ; an:denominator ?b . ?a an:minorUnits ?x . ?b an:minorUnits ?value }
      FILTER(?x != ?value)`,
  )} .

an:SameMoneyShape a sh:NodeShape ;
  sx:selftestFixture """t:bad a an:Ratio ; an:numerator t:a ; an:denominator t:b .
    t:a an:basis an:Collected . t:b an:basis an:Booked .""" ;
  sh:targetClass an:Ratio ;
  ${query(
      'This rate divides one kind of money by another. Use the same kind, or say why they’re compared.',
      `$this an:numerator ?a ; an:denominator ?b .
      ?a an:basis ?x .
      ?b an:basis ?value .
      FILTER(?x != ?value)
      FILTER NOT EXISTS { $this an:comparedBecause ?why }`,
  )} .
`;

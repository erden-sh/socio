/** What an address ends in, after the last `#` or `/`. */
export const lastName = (iri: string) => iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1);

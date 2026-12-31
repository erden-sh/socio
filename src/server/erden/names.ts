/** What an address ends in, after the last `#` or `/`. */
export const lastName = (iri: string) => iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1);

/** That something has a value: `term` as Erden writes it, an N-Triples term. */
export interface Stated {
    about: string;
    path: string;
    term: string;
}
/** What a statement's place is kept under. No address has a space. */
export const statedAs = ({ about, path, term }: Stated) => `${about} ${path} ${term}`;

/** What other features, and the HTTP edge, know of Erden. */
import { Context } from 'effect';

import type { MetricProblem } from '@socio/shared/metrics/api';
import type { VersionedMetric } from '@socio/shared/metrics/turtle';

/** Making a project and saving one, whose routes set their own body limit (`routes.ts`): POST the first, PUT the other. */
export const ERDEN_CREATE_PATH = /^\/api\/erden\/projects$/;
export const ERDEN_SAVE_PATH = /^\/api\/erden\/projects\/[^/]+$/;

export type ProblemKind =
    /** Something breaks a rule, or Erden found no example that shows the rule works. */
    | 'rule_broken'
    | 'rule_untested'
    /** A rule, or a file, isn't one Erden can read. */
    | 'rule_invalid'
    | 'not_turtle'
    /** A property doesn't say what it is said of, what it holds, or either. */
    | 'property_no_domain'
    | 'property_no_range'
    | 'property_incomplete'
    /** A word of somebody else's, which nothing here declares. */
    | 'term_unknown'
    | 'contradiction'
    | 'unresolved'
    /** A note: a property nothing declares, misspelled maybe. Erden passes over what is said with it. */
    | 'property_undeclared'
    /** Notes: a rule is about a class nothing declares, or rules are about what isn't there yet. */
    | 'class_undeclared'
    | 'rule_idle';

export interface ErdenProblem {
    /** What kind of problem it is, where that is known. */
    kind?: ProblemKind;
    /** What it is about, as an IRI; absent when it is the whole project. */
    about?: string;
    /** The property it is about, and the rule it breaks, as IRIs. */
    path?: string;
    rule?: string;
    /** The value that breaks the rule, for a person to read and, unless it is very long, as Erden has it: an N-Triples term. */
    value?: { text: string; term?: string };
    /** The file that couldn't be read, and where. */
    file?: string;
    line?: number;
    /** What `message` gives as the reason, by itself: the words of a rule or of Erden, which nobody can translate. */
    why?: string;
    message: string;
}
/** `unknown`: it answers in a form of its report that this server doesn't know. */
export type Unavailable = 'missing' | 'unconfined' | 'broken' | 'unknown';

/**
 * What a check says, and the one rule for whoever waits on it to publish:
 * - `passed`: go on. It may still have `notes`: what Erden passed over.
 * - `failed`: refuse, with the problems. Also for a project Erden gave no answer
 *   on (too slow, too big, a crash) while it passes one known to be good: Erden
 *   works, so the files are at fault. Then it is `unfinished`: nobody can say that
 *   anything in the files is wrong, and whoever tells a person has to say so.
 * - `busy`: too many wait, or the server is stopping. Refuse, and ask the person
 *   to try again: anyone can fill a queue.
 * - `unavailable`: Erden isn't here, can't be shut in, answers in a form nobody
 *   here knows, or fails the known good project too. Go on without it: Socio's
 *   own checks stand, and a broken extra program must not stop a workspace.
 *   Nothing in a project can lead here.
 */
export type ErdenAnswer =
    | { status: 'passed'; notes?: ErdenProblem[] }
    | { status: 'failed'; problems: ErdenProblem[]; notes?: ErdenProblem[]; unfinished?: true }
    | { status: 'busy' }
    | { status: 'unavailable'; reason: Unavailable };

/** What Erden says of drafts about to go live. Only `failed` and `busy` keep them from it (`ErdenAnswer`). */
export type MetricsAnswer =
    | { status: 'passed' | 'busy' | 'unavailable' }
    /** Each problem with the draft it is in and the field to change. */
    | { status: 'failed'; problems: MetricProblem[] };

export interface ErdenChecksShape {
    /**
     * Drafts going live together, with the published versions their ratios
     * divide (`parts`). A fault that was there without the drafts is logged, and
     * not held against them. Takes seconds: never call it in a unit of work.
     */
    metrics(drafts: readonly VersionedMetric[], parts: readonly VersionedMetric[]): Promise<MetricsAnswer>;
    /** A project's files as people wrote them, with their words in `namespace`. Takes seconds too. */
    project(files: Readonly<Record<string, string>>, namespace: string): Promise<ErdenAnswer>;
    /** Whether this server has an Erden it can run at all. */
    installed(): boolean;
}

export class ErdenChecks extends Context.Service<ErdenChecks, ErdenChecksShape>()('socio/erden/ErdenChecks') {}

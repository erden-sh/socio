import { useEffect, useId, useState } from 'react';
import { Link, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    ERDEN_PROJECT_CODES,
    ERDEN_WORD_LIMITS,
    type ErdenProject,
    type ErdenProjectWords,
    type ErdenText,
    type ErdenWord,
    type WriteErdenWordBody,
} from '@socio/shared/erden/api';
import { listFormat } from '@socio/shared/locale';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { useShell } from '../../shell/shell-context';

import { LeaveDialog, type Leaving } from './LeaveDialog';
import { whoSaved } from './save-project';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

const linkClass = 'text-foreground underline underline-offset-4';
type Part = 'label' | 'meaning';
const PARTS = ['label', 'meaning'] as const;
/** As a field has it. */
const plain = (text: ErdenText | undefined) => (text?.text ?? '').replace(/\r\n?/g, '\n').trim();
type Texts = Pick<ErdenWord, Part>;

/** What keeps a change from being saved. What was typed stays in every case. */
type Kept =
    | { why: 'theirs'; name?: string | undefined; parts: Part[] }
    | { why: 'gone' }
    | { why: 'file'; file: string; line?: number | undefined }
    /** When saving goes on. */
    | { why: 'wait'; until: number }
    | { why: 'error'; text: string };

/**
 * Changes what a word is called and what it means, where it stands. It is one
 * save, which replaces those texts in the word's file and nothing else.
 */
export function WordForm({
    project,
    revision,
    word,
    toFile,
    onSaved,
    onClose,
}: {
    /** The project's id. */
    project: string;
    /** The save the word was read in. */
    revision: number;
    word: ErdenWord;
    toFile: (file?: string, line?: number) => To;
    /** With the texts as they are now, in which save, and the project when this was what saved them. */
    onSaved: (now: Texts, revision: number, project?: ErdenProject) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const { setDirty } = useShell();
    const id = useId();
    /** What the texts said when they were last read. */
    const [base, setBase] = useState<Texts>(word);
    const [readIn, setReadIn] = useState(revision);
    const [typed, setTyped] = useState({ label: plain(word.label), meaning: plain(word.meaning) });
    const [busy, setBusy] = useState(false);
    const [kept, setKept] = useState<Kept>();
    const [leaving, setLeaving] = useState<Leaving>();
    const changed = PARTS.filter((part) => typed[part].trim() !== plain(base[part]));
    const empty = changed.some((part) => !typed[part].trim());
    // One that is there already may be longer.
    const long = changed.includes('label') && typed.label.trim().length > ERDEN_WORD_LIMITS.name;
    const dirty = changed.length > 0;
    useEffect(() => {
        // Another part of the page, or another save, takes the form away too.
        setDirty(dirty, { leaves: () => true, ask: setLeaving });
        return () => setDirty(false);
    }, [dirty, setDirty]);

    const until = kept?.why === 'wait' ? kept.until : 0;
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        if (!until) {
            return;
        }
        const tick = () => {
            const left = Math.ceil((until - Date.now()) / 1000);
            setSeconds(Math.max(0, left));
            if (left <= 0) {
                setKept(undefined);
            }
        };
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [until]);

    const path = `/erden/projects/${encodeURIComponent(project)}`;
    const now = (): Texts => ({
        ...base,
        ...Object.fromEntries(
            changed.map((part) => {
                const lang = base[part]?.lang ?? base[part === 'label' ? 'meaning' : 'label']?.lang;
                return [part, { text: typed[part].trim(), ...(lang ? { lang } : {}) }];
            }),
        ),
    });
    /** Someone else changed the same text: what it says now, for the person to decide. */
    const readTheirs = async () => {
        const read = await api<ErdenProjectWords>(`${path}/words`);
        const theirs = read.words?.words.find(({ iri }) => iri === word.iri);
        if (!theirs) {
            // Not every word may have been read: then it can be there still.
            const all = read.words && !read.words.moreWords;
            return setKept(all ? { why: 'gone' } : { why: 'file', file: word.file });
        }
        if (PARTS.some((part) => theirs[part]?.cut)) {
            return setKept({ why: 'file', file: theirs.file });
        }
        const parts = changed.filter((part) => plain(theirs[part]) !== plain(base[part]));
        if (changed.every((part) => plain(theirs[part]) === typed[part].trim())) {
            return onSaved(theirs, read.revision);
        }
        const { name } = await whoSaved(project, readIn, read.revision);
        setBase(theirs);
        setReadIn(read.revision);
        // What this person left alone follows theirs.
        setTyped({
            label: changed.includes('label') ? typed.label : plain(theirs.label),
            meaning: changed.includes('meaning') ? typed.meaning : plain(theirs.meaning),
        });
        setKept({ why: 'theirs', name, parts });
    };
    const save = async () => {
        if (busy || !dirty || empty || long || until) {
            return;
        }
        setBusy(true);
        const said = (part: Part) => {
            const was = base[part];
            return { was: was ? { text: was.text, ...(was.lang ? { lang: was.lang } : {}) } : null, now: typed[part] };
        };
        const body: WriteErdenWordBody = {
            revision: readIn,
            iri: word.iri!,
            ...Object.fromEntries(changed.map((part) => [part, said(part)])),
        };
        try {
            const saved = await api<ErdenProject>(`${path}/words`, 'PUT', body);
            onSaved(now(), saved.revision, saved);
            return;
        } catch (error) {
            const { code, params } = error instanceof ApiError ? error : {};
            const failed = (reason: unknown) =>
                setKept({ why: 'error', text: errorText(reason, t('erden:write.failed')) });
            if (code === ERDEN_PROJECT_CODES.wordChanged) {
                await readTheirs().catch(failed);
            } else if (code === ERDEN_PROJECT_CODES.wordInFiles && typeof params?.file === 'string') {
                const line = typeof params.line === 'number' ? params.line : undefined;
                setKept({ why: 'file', file: params.file, line });
            } else if (code === ERDEN_PROJECT_CODES.saveLimit && typeof params?.seconds === 'number') {
                setKept({ why: 'wait', until: Date.now() + params.seconds * 1000 });
            } else {
                failed(error);
            }
        }
        setBusy(false);
    };

    const fileLink = (file: string, line?: number) => (
        <Link to={toFile(file, line)} target="_blank" className={linkClass}>
            {file}
        </Link>
    );
    const others = [...new Set(word.also.map(({ file }) => file))].filter((file) => file !== word.file);
    const tooLong = PARTS.some((part) => word[part]?.cut);
    if (tooLong) {
        return (
            <div data-slot="erden-write" className="grid gap-3 text-sm">
                <p role="status" className="rounded-xl bg-muted px-4 py-3">
                    <Trans t={t} i18nKey="erden:write.too-long" components={{ file: fileLink(word.file) }} />
                </p>
                <Button type="button" variant="outline" className="justify-self-end" autoFocus onClick={onClose}>
                    {t('erden:edit.cancel')}
                </Button>
            </div>
        );
    }
    return (
        <form
            data-slot="erden-write"
            className="mb-2 grid gap-3"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
        >
            {kept && (
                <div role="alert" className="grid gap-1.5 rounded-xl bg-muted px-4 py-3 text-sm wrap-anywhere">
                    {kept.why === 'theirs' && (
                        <>
                            <p>
                                {kept.name ? t('erden:write.theirs', { name: kept.name }) : t('erden:write.someones')}
                            </p>
                            {kept.parts.map((part) => (
                                <p key={part} lang={base[part]?.lang} className="whitespace-pre-line">
                                    {base[part]
                                        ? t('erden:write.said', { text: base[part].text })
                                        : t('erden:write.none')}
                                </p>
                            ))}
                        </>
                    )}
                    {kept.why === 'gone' && <p>{t('erden:write.gone')}</p>}
                    {kept.why === 'file' && (
                        <p>
                            <Trans
                                t={t}
                                i18nKey="erden:write.in-file"
                                components={{ file: fileLink(kept.file, kept.line) }}
                            />
                        </p>
                    )}
                    {kept.why === 'error' && <p>{kept.text}</p>}
                    {/* Read aloud once, not every second. */}
                    {kept.why === 'wait' && <p>{t('erden:write.wait')}</p>}
                </div>
            )}
            <label className="grid gap-1.5 text-sm font-medium">
                {t('erden:write.word')}
                <Input
                    value={typed.label}
                    lang={base.label?.lang}
                    placeholder={word.name}
                    maxLength={Math.max(ERDEN_WORD_LIMITS.name, plain(word.label).length)}
                    readOnly={busy}
                    onChange={({ target }) => setTyped({ ...typed, label: target.value })}
                    autoComplete="off"
                />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
                {t('erden:write.meaning')}
                <Textarea
                    value={typed.meaning}
                    lang={base.meaning?.lang}
                    aria-describedby={`${id}-help`}
                    maxLength={ERDEN_WORD_LIMITS.text}
                    rows={3}
                    readOnly={busy}
                    onChange={({ target }) => setTyped({ ...typed, meaning: target.value })}
                    autoFocus
                />
            </label>
            <div id={`${id}-help`} className="grid gap-1 text-xs text-muted-foreground">
                {empty && <p role="status">{t('erden:write.empty')}</p>}
                {long && <p role="status">{t('erden:write.long-word', { max: ERDEN_WORD_LIMITS.name })}</p>}
                {word.rules.length > 0 && <p>{t('erden:write.rules', { count: word.rules.length })}</p>}
                {others.length > 0 && <p>{t('erden:write.also', { files: listFormat().format(others) })}</p>}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                    {kept?.why !== 'theirs'
                        ? t('erden:edit.cancel')
                        : kept.name
                          ? t('erden:write.keep', { name: kept.name })
                          : t('erden:write.keep-theirs')}
                </Button>
                <Button type="submit" disabled={busy || !dirty || empty || long || !!until || kept?.why === 'gone'}>
                    {until
                        ? t('erden:write.save-in', { count: seconds })
                        : kept?.why === 'theirs'
                          ? t('erden:write.save-mine')
                          : t('erden:edit.save')}
                </Button>
            </div>
            <LeaveDialog leaving={leaving} line={t('erden:leave.word')} onStay={() => setLeaving(undefined)} />
        </form>
    );
}

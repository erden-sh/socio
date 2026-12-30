import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useContext, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, View, type ViewInstance } from 'react-native';

import type { WriteCell } from '@socio/shared/dataset-views/contract';

import { pickerLocale } from '../i18n/picker-locale';
import { useLanguage, useSay } from '../i18n/use-t';
import { datasets, dataspaceViews } from '../i18n/words';
import { pickedValue, pickerDate } from '../shell/dataset-writes';
import { useColors, useScheme } from '../theme/scheme';
import { AppSymbol, Button, Text } from '../ui';
import { SheetReveal } from '../ui/in-sheet';

// A date or date-and-time field's picker (CB-469): the system's own,
// @react-native-community/datetimepicker. iOS draws UIDatePicker inline (the
// calendar, and the time wheel for a datetime) under the field's row, with
// Cancel and Save, and a sheet brings them all into view (`SheetReveal`);
// Android opens Material's date dialog, then its time dialog
// for a datetime, and sets the value as the dialog is confirmed. A calendar
// date is picked in UTC so it is the same day in any zone; a datetime in the
// view's zone (`timeZone`). Clear empties it. Its words are `app.datasets`'s
// `date-field.*`, with the web's Cancel (`dataspace.views:cancel`). iOS's
// calendar names its months and days in the app's language (`pickerLocale`,
// socio-145); Android's dialog has no locale setting: it speaks the app's
// per-app language, which the app's language setting sets (socio-147,
// i18n/android-locale.ts).

export function DateField(props: {
    label: string;
    /** The value as text, '' for none. */
    text: string;
    value: unknown;
    time: boolean;
    timeZone: string;
    onChange: (to: WriteCell) => void;
    /** The row is open for editing (iOS's inline picker); Android opens its dialog at once. */
    onClose?: () => void;
    busy?: boolean;
    /** It always has a date: no Clear, and its label shows beside the date. */
    required?: boolean;
    testID: string;
}) {
    const say = useSay();
    const locale = pickerLocale(useLanguage());
    const scheme = useScheme();
    const colors = useColors();
    const zone = props.time ? props.timeZone : 'UTC';
    const [draft, setDraft] = useState(() => pickerDate(props.value, props.time));
    const [open, setOpen] = useState(false);
    const reveal = useContext(SheetReveal);
    const field = useRef<ViewInstance>(null);
    useEffect(() => (open && reveal && field.current ? reveal(field.current) : undefined), [open, reveal]);
    const openAndroid = () => {
        DateTimePickerAndroid.open({
            value: pickerDate(props.value, props.time),
            mode: 'date',
            timeZoneName: zone,
            onValueChange: (_event, day) => {
                if (!props.time) {
                    props.onChange(pickedValue(day, false));
                    return;
                }
                DateTimePickerAndroid.open({
                    value: day,
                    mode: 'time',
                    timeZoneName: zone,
                    onValueChange: (_e, at) => props.onChange(pickedValue(at, true)),
                });
            },
        });
    };
    const empty = props.text === '';
    return (
        <View ref={field} className="gap-2" testID={props.testID}>
            <View className="flex-row items-center gap-2">
                <Pressable
                    className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2"
                    accessibilityRole="button"
                    accessibilityLabel={say(
                        empty
                            ? datasets('date-field.label-empty', { field: props.label })
                            : datasets('date-field.label', { field: props.label, date: props.text }),
                    )}
                    accessibilityHint={say(datasets(props.time ? 'date-field.hint-time' : 'date-field.hint'))}
                    onPress={() => {
                        if (Platform.OS === 'android') {
                            openAndroid();
                        } else {
                            setDraft(pickerDate(props.value, props.time));
                            setOpen(!open);
                        }
                    }}
                    testID={`${props.testID}-open`}
                >
                    <AppSymbol name="calendar" size={16} color="muted-foreground" />
                    {props.required ? <Text tone="muted">{props.label}</Text> : null}
                    <Text tone={empty ? 'muted' : 'default'} className="min-w-0 flex-1">
                        {empty
                            ? say(datasets(props.time ? 'date-field.choose-time' : 'date-field.choose'))
                            : props.text}
                    </Text>
                </Pressable>
                {empty || props.required ? null : (
                    <Button
                        label={say(datasets('date-field.clear', { field: props.label }))}
                        icon="x"
                        iconOnly
                        variant="ghost"
                        busy={props.busy === true}
                        onPress={() => {
                            setOpen(false);
                            props.onChange(null);
                        }}
                        testID={`${props.testID}-clear`}
                    />
                )}
            </View>
            {Platform.OS === 'ios' && open ? (
                <View className="gap-2">
                    <DateTimePicker
                        value={draft}
                        mode={props.time ? 'datetime' : 'date'}
                        display="inline"
                        locale={locale}
                        timeZoneName={zone}
                        themeVariant={scheme}
                        accentColor={colors.primary}
                        onValueChange={(_event, date) => setDraft(date)}
                        // It takes its own width, past the screen's at the largest text sizes, but no more than this.
                        style={{ maxWidth: '100%' }}
                        testID={`${props.testID}-picker`}
                    />
                    <View className="flex-row justify-end gap-3">
                        <Button
                            label={say(dataspaceViews('cancel'))}
                            variant="ghost"
                            onPress={() => {
                                setOpen(false);
                                props.onClose?.();
                            }}
                        />
                        <Button
                            label={say(datasets('date-field.save'))}
                            onPress={() => {
                                setOpen(false);
                                props.onChange(pickedValue(draft, props.time));
                            }}
                            testID={`${props.testID}-save`}
                        />
                    </View>
                </View>
            ) : null}
        </View>
    );
}

import { Monitor, Moon, Sun, SunMoon, type LucideIcon } from 'lucide-react';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';
import { useContext, useId } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { isThemeId, resolveAppearance, THEME_IDS } from '@socio/shared/settings/appearance';

import { onDemand } from '../i18n/on-demand';

import {
    DropdownMenuGroup,
    DropdownMenuLabel,
    DropdownMenuPortal,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { ShellContext } from '@/shell/shell-context';
import { useThemeChoice, useThemeChoices, type ThemeChoice } from '@/shell/theme';

const icons: Record<ThemeChoice, LucideIcon> = {
    light: Sun,
    dark: Moon,
    system: Monitor,
};

/**
 * Light, Dark and System side by side in the header's Help menu
 * (CB-308): a segmented control of radio items, the current one raised.
 * Arrow keys move through them like the menu's other items.
 */
export function ThemeSegments({ label }: { label?: string } = {}) {
    const { t } = useTranslation(['shell.help']);
    const { choice, setChoice } = useThemeChoice();
    const themeChoices = useThemeChoices();
    const labelId = useId();
    return (
        <DropdownMenuGroup>
            <DropdownMenuLabel id={labelId} className="px-2 pt-1 pb-1 text-xs font-normal text-muted-foreground">
                {label ?? t('shell.help:theme.title')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
                aria-labelledby={labelId}
                value={choice}
                onValueChange={(value) => setChoice(value as ThemeChoice)}
                data-slot="theme-segments"
                className="mx-1 mb-1 grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5"
            >
                {themeChoices.map(({ value, label }) => {
                    const Icon = icons[value];
                    return (
                        <DropdownMenuPrimitive.RadioItem
                            key={value}
                            value={value}
                            // Picking one keeps the menu open, so the change is seen.
                            onSelect={(event) => event.preventDefault()}
                            className="flex h-7 cursor-default items-center justify-center gap-1.5 rounded-sm text-[13px] text-muted-foreground outline-hidden select-none focus-visible:ring-2 focus-visible:ring-ring data-highlighted:text-foreground data-[state=checked]:bg-popover data-[state=checked]:text-foreground data-[state=checked]:shadow-xs [&_svg]:size-3.5 [&_svg]:shrink-0"
                        >
                            <Icon aria-hidden />
                            {label}
                        </DropdownMenuPrimitive.RadioItem>
                    );
                })}
            </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
    );
}

/** The Theme submenu's color mode and personal palette controls. */
const AppearanceChoices = onDemand(['shell.help', 'settings.appearance'], function AppearanceChoices() {
    const { t } = useTranslation(['settings.appearance']);
    const shell = useContext(ShellContext);
    const paletteLabelId = useId();
    const personalTheme = shell?.workspace.preferences?.themeId;
    const workspaceTheme = resolveAppearance({ defaultThemeId: shell?.state.settings.defaultThemeId }).themeId;
    return (
        <>
            <ThemeSegments label={t('settings.appearance:personal.colorMode')} />
            {shell && (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel id={paletteLabelId} className="text-xs font-normal text-muted-foreground">
                        {t('settings.appearance:personal.theme')}
                    </DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                        aria-labelledby={paletteLabelId}
                        value={personalTheme ?? ''}
                        onValueChange={(value) => {
                            if (value === '' || isThemeId(value)) {
                                void shell.mutate('/preferences', 'PATCH', { themeId: value || null });
                            }
                        }}
                    >
                        <DropdownMenuRadioItem value="">
                            {t('settings.appearance:personal.inherit', {
                                theme: t(`settings.appearance:themes.${workspaceTheme}`),
                            })}
                        </DropdownMenuRadioItem>
                        {THEME_IDS.map((id) => (
                            <DropdownMenuRadioItem key={id} value={id}>
                                {t(`settings.appearance:themes.${id}`)}
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </>
            )}
        </>
    );
});

/**
 * The account menu's Theme submenu, showing the current choice (once
 * `shell.help` is in, as before palettes: the menu's first item doesn't
 * wait for them). Its color mode and personal palette controls come with
 * `settings.appearance`, which it starts loading.
 */
export const ThemeSubmenu = onDemand(['shell.help'], function ThemeSubmenu() {
    const { t } = useTranslation(['shell.help']);
    useTranslation(['settings.appearance']);
    const { choice } = useThemeChoice();
    const label = useThemeChoices().find((item) => item.value === choice)!.label;
    const Icon = choice === 'system' ? SunMoon : icons[choice];
    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger>
                <Icon />
                <span className="flex-1">{t('shell.help:theme.title')}</span>
                <span className="text-xs text-muted-foreground">{label}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
                <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) min-w-64 overflow-y-auto">
                    <AppearanceChoices />
                </DropdownMenuSubContent>
            </DropdownMenuPortal>
        </DropdownMenuSub>
    );
});

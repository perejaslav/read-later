// @ts-check

/**
 * Theme application. The CSS lives in `modules/styles/theme.css`; this module
 * only decides which palette is active and keeps `data-theme` in sync with the
 * system preference when the user chose `system`.
 */

export const THEMES = /** @type {const} */ (['system', 'light', 'dark'])
export const DENSITIES = /** @type {const} */ (['comfortable', 'compact'])

/** @typedef {'system'|'light'|'dark'} ThemePreference */
/** @typedef {'light'|'dark'} ResolvedTheme */

/**
 * @param {unknown} value
 * @returns {value is ThemePreference}
 */
export function isThemePreference (value) {
    return typeof value === 'string' && THEMES.includes(/** @type {ThemePreference} */ (value))
}

/**
 * @param {string} preference
 * @param {boolean} prefersDark
 * @returns {ResolvedTheme}
 */
export function resolveTheme (preference, prefersDark) {
    if (preference === 'light' || preference === 'dark') return preference
    return prefersDark ? 'dark' : 'light'
}

/**
 * @param {HTMLElement|null} [root]
 * @returns {HTMLElement|null}
 */
function resolveRoot (root) {
    return root ?? globalThis.document?.documentElement ?? null
}

/**
 * Apply the palette and motion preference to a root element (the `<html>` by
 * default) and return the resolved theme.
 * @param {string} [preference]
 * @param {{root?: HTMLElement, media?: typeof globalThis.matchMedia}} [options]
 * @returns {ResolvedTheme}
 */
export function applyTheme (preference = 'system', { root, media } = {}) {
    const element = resolveRoot(root)
    const matchMedia = media ?? globalThis.matchMedia?.bind(globalThis)
    const prefersDark = matchMedia ? Boolean(matchMedia('(prefers-color-scheme: dark)').matches) : false
    const prefersReducedMotion = matchMedia ? Boolean(matchMedia('(prefers-reduced-motion: reduce)').matches) : false

    const theme = resolveTheme(preference, prefersDark)

    if (element) {
        element.dataset.theme = theme
        element.dataset.themePreference = isThemePreference(preference) ? preference : 'system'
        element.dataset.reducedMotion = prefersReducedMotion ? 'true' : 'false'
        element.style.colorScheme = theme
    }

    return theme
}

/**
 * Apply the density setting (`comfortable` by default, `compact` is the
 * compact mode from the brief).
 * @param {string} [density]
 * @param {HTMLElement} [root]
 */
export function applyDensity (density = 'comfortable', root) {
    const element = resolveRoot(root)
    if (!element) return
    element.dataset.density = DENSITIES.includes(/** @type {'comfortable'|'compact'} */ (density)) ? density : 'comfortable'
}

/**
 * Re-apply the theme whenever the system palette or motion preference changes.
 * Returns a disposer.
 * @param {string} preference
 * @param {(theme: ResolvedTheme) => void} [onChange]
 * @param {{root?: HTMLElement, media?: typeof globalThis.matchMedia}} [options]
 * @returns {() => void}
 */
export function watchTheme (preference, onChange, { root, media } = {}) {
    const matchMedia = media ?? globalThis.matchMedia?.bind(globalThis)
    if (!matchMedia) return () => {}

    const queries = [
        matchMedia('(prefers-color-scheme: dark)'),
        matchMedia('(prefers-reduced-motion: reduce)'),
    ]

    const update = () => {
        const theme = applyTheme(preference, { root, media })
        if (onChange) onChange(theme)
    }

    for (const query of queries) {
        if (typeof query.addEventListener === 'function') query.addEventListener('change', update)
    }

    return () => {
        for (const query of queries) {
            if (typeof query.removeEventListener === 'function') query.removeEventListener('change', update)
        }
    }
}

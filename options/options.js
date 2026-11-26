import * as storage from '../modules/chrome/storage.mjs'
import { getSiteFaviconUrl } from '../modules/favicon.mjs'
import { setupTooltips } from '../modules/tooltip.mjs'
import {
    parseReadingList,
    parseReadingListUrl,
    serializeReadingList,
} from './readingListFormat.mjs'

let currentOptions
let exportItems = []
let copyResetTimer
let optionsSaveQueue = Promise.resolve()
let optionsChangeId = 0

const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]

function bindSidebarNavigation () {
    const links = [...document.querySelectorAll('.sidebar-link')]
    const sections = [...document.querySelectorAll('.settings-section')]
    const setActiveLink = sectionId => {
        links.forEach(link => {
            const isActive = link.hash === `#${sectionId}`
            link.classList.toggle('active', isActive)
            if (isActive) {
                link.setAttribute('aria-current', 'page')
            } else {
                link.removeAttribute('aria-current')
            }
        })
    }

    const initialSection = location.hash.slice(1) || sections[0]?.id
    if (initialSection) setActiveLink(initialSection)

    links.forEach(link => link.addEventListener('click', () => {
        setActiveLink(link.hash.slice(1))
    }))

    const observer = new IntersectionObserver(entries => {
        const visibleSection = entries
            .filter(entry => entry.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (visibleSection) setActiveLink(visibleSection.target.id)
    }, {
        rootMargin: '-10% 0px -70% 0px',
        threshold:  0,
    })

    sections.forEach(section => observer.observe(section))
}

function bindOptionControls () {
    for (const control of $$('.option-control')) {
        control.addEventListener('change', updateOptionHints)
        control.addEventListener('change', saveOptions)
    }
}

async function loadOptions () {
    try {
        currentOptions = await storage.getOptions()
        applyOptions(currentOptions)
        await updateStorageStatus()
    } catch (error) {
        console.error('Read Later: unable to load options.', error)
        setStatus($('#optionsStatus'), 'Could not load options.', 'error')
    }
}

function saveOptions () {
    const nextOptions = readOptions()
    const changeId = ++optionsChangeId
    enableAvailableOptionControls()
    setStatus($('#optionsStatus'), '')
    // Keep controls usable while serializing writes. Older results must not
    // replace newer edits that are already visible in the form.
    optionsSaveQueue = optionsSaveQueue.then(() => persistOptions(nextOptions, changeId))
}

async function persistOptions (nextOptions, changeId) {
    const previousOptions = currentOptions
    try {
        const result = await storage.setOptions(nextOptions)
        currentOptions = result.options
        if (changeId !== optionsChangeId) return
        applyOptions(currentOptions)

        if (result.syncError) {
            setStatus(
                $('#optionsStatus'),
                'Saved on this computer, but Chrome could not sync these options.',
                'warning'
            )
        } else {
            setStatus($('#optionsStatus'), '')
        }
    } catch (error) {
        console.error('Read Later: unable to save options.', error)
        if (changeId !== optionsChangeId) return
        if (previousOptions) {
            currentOptions = previousOptions
            applyOptions(previousOptions)
        }
        setStatus($('#optionsStatus'), 'Could not save these options.', 'error')
    } finally {
        if (changeId === optionsChangeId) enableAvailableOptionControls()
    }
}

function readOptions () {
    return {
        itemNewTab:           $('#itemNewTab').checked,
        keepSavedTab:         $('#keepSavedTab').checked,
        itemHoverMode:        $('#itemHoverMode').value,
        selectedItemIconMode: getChoice('selectedItemIconMode'),
        countFormat:          getChoice('countFormat'),
        archiveMode:          $('#archiveMode').checked,
        archiveRetentionDays: Number($('#archiveRetentionDays').value),
        isOptions:            true,
    }
}

const itemHoverModeHints = {
    mixed:   'Short titles stay still, longer titles scroll, and very long titles show the title and URL.',
    details: 'Shows the URL after a short pause, with the full title when it is cut off.',
    title:   'Titles that are cut off scroll so you can read them in place.',
    never:   'Titles stay still and no details are shown.',
}

// Toggle groups are radio buttons sharing a name.
const getChoice = name => $(`input[name="${name}"]:checked`)?.value

function setChoice (name, value) {
    for (const input of $$(`input[name="${name}"]`)) {
        input.checked = input.value === value
    }
}

function updateOptionHints () {
    $('#itemNewTabHint span').textContent = $('#itemNewTab').checked
        ? 'the current tab'
        : 'a new tab'
    $('#itemHoverModeHint').textContent = itemHoverModeHints[$('#itemHoverMode').value] ?? ''
}

function applyOptions (options) {
    $('#itemNewTab').checked = Boolean(options?.itemNewTab)
    $('#keepSavedTab').checked = Boolean(options?.keepSavedTab)
    $('#itemHoverMode').value = options?.itemHoverMode
    setChoice('selectedItemIconMode', options?.selectedItemIconMode ?? 'always')
    setChoice('countFormat', options?.countFormat ?? 'slash')
    $('#archiveMode').checked = Boolean(options?.archiveMode)
    $('#archiveRetentionDays').value = String(options?.archiveRetentionDays ?? 0)
    updateOptionHints()
}

async function updateStorageStatus () {
    const storageStatus = $('#storageStatus')
    try {
        const [pages, localUrls, syncFull] = await Promise.all([
            storage.sortSavedByLatest(),
            storage.getLocalOverflowUrls(),
            storage.isSyncFull(),
        ])
        const local = localUrls.length
        if (local) {
            setStatus(
                storageStatus,
                `${pages.length - local} synced, ${local} on this computer only.`,
                'warning'
            )
        } else if (syncFull) {
            setStatus(storageStatus, 'Chrome Sync is full.', 'warning')
        } else if (pages.length) {
            setStatus(storageStatus, `${pluralize(pages.length, 'item')}, all synced.`)
        } else {
            setStatus(storageStatus, 'No saved items.')
        }
    } catch (error) {
        console.warn('Read Later: unable to check Chrome sync storage.', error)
        setStatus(storageStatus, '')
    }
}

function enableAvailableOptionControls () {
    for (const control of $$('.option-control')) control.disabled = false
    $('#archiveRetentionDays').disabled = !$('#archiveMode').checked
}

function bindImportControls () {
    $('#jsonInput').addEventListener('input', () => {
        updateImportButton()
        hideImportResult()
    })

    $('#fileInput').addEventListener('change', event => loadImportFile(event.target.files[0]))

    const drop = $('#importDrop')
    for (const type of ['dragenter', 'dragover']) {
        drop.addEventListener(type, event => {
            if (!event.dataTransfer?.types.includes('Files')) return
            event.preventDefault()
            drop.classList.add('is-dragging')
        })
    }
    for (const type of ['dragleave', 'drop']) {
        drop.addEventListener(type, () => drop.classList.remove('is-dragging'))
    }
    drop.addEventListener('drop', event => {
        const file = event.dataTransfer?.files[0]
        if (!file) return
        event.preventDefault()
        loadImportFile(file)
    })

    $('#importButton').addEventListener('click', importReadingList)
    updateImportButton()
}

async function loadImportFile (file) {
    if (!file) return

    hideImportResult()
    try {
        $('#jsonInput').value = await file.text()
        $('#fileName').textContent = file.name
    } catch (error) {
        console.error('Read Later: unable to read import file.', error)
        showImportResult('This file could not be read.', 'error')
    }
    updateImportButton()
}

async function importReadingList () {
    const content = $('#jsonInput').value.trim()
    if (!content) return

    $('#importButton').disabled = true
    $('#importButton').textContent = 'Importing…'
    hideImportResult()

    try {
        const results = await importItems(content)
        showImportResults(results)

        if (results.success > 0) {
            // Clear the input so the same list is not imported twice.
            $('#jsonInput').value = ''
            $('#fileInput').value = ''
            $('#fileName').textContent = ''
        }

        await Promise.all([
            loadOptions(),
            refreshExport(),
        ])
    } catch (error) {
        console.error('Read Later: import failed.', error)
        showImportResult('This is not valid JSON or JSONL.', 'error')
    } finally {
        $('#importButton').textContent = 'Import'
        updateImportButton()
    }
}

function showImportResults ({ success, skipped, usedLocalFallback }) {
    const imported = `Imported ${pluralize(success, 'item')}.`
    const message = success === 0
        ? `Nothing was imported. ${pluralize(skipped.length, 'entry', 'entries')} skipped.`
        : skipped.length
            ? `${imported} ${skipped.length} skipped.`
            : imported
    const overflow = usedLocalFallback
        ? ' Some items are stored on this computer because Chrome Sync is full.'
        : ''
    const type = success === 0 ? 'error' : skipped.length || usedLocalFallback ? 'warning' : 'success'

    showImportResult(message + overflow, type)
    updateStorageStatus()

    if (!skipped.length) return
    const shown = skipped.slice(0, 20)
    const list = $('#importSkipped ul')
    list.replaceChildren(...shown.map(({ location, reason }) => {
        const item = document.createElement('li')
        item.append(createElement('span', location), ` · ${reason}`)
        return item
    }))
    if (skipped.length > shown.length) {
        list.append(createElement('li', `…and ${skipped.length - shown.length} more`))
    }
    $('#importSkipped summary').textContent = `Show skipped ${skipped.length === 1 ? 'entry' : 'entries'}`
    $('#importSkipped').hidden = false
    $('#importSkipped').open = success === 0
}

function showImportResult (message, type) {
    setStatus($('#importStatus'), message, type)
    $('#importSkipped').hidden = true
    $('#importResult').hidden = false
    $('#importResult').dataset.type = type
}

function hideImportResult () {
    $('#importResult').hidden = true
    setStatus($('#importStatus'), '')
}

function pluralize (count, singular, plural = `${singular}s`) {
    return `${count} ${count === 1 ? singular : plural}`
}

function describeImportError (error) {
    if (error instanceof SyntaxError) return 'Not valid JSON'
    if (error.message.startsWith('Missing required field')) return 'Missing URL or title'
    if (error.message === 'Unsupported URL scheme') return 'Unsupported kind of URL'
    if (error instanceof TypeError || error.message.startsWith('Invalid URL')) {
        return 'Not a complete URL'
    }
    return error.message
}

async function importItems (content) {
    const entries = parseReadingList(content)
    const results = {
        success:           0,
        failed:            0,
        skipped:           [],
        usedLocalFallback: false,
    }

    for (const entry of entries) {
        try {
            if (entry.error) throw entry.error
            const imported = entry.item

            if (!imported?.url || !imported?.title) {
                throw new Error('Missing required field: url or title')
            }

            const url = parseReadingListUrl(imported.url)
            const page = {
                url,
                title:      imported.title,
                favIconUrl: getSiteFaviconUrl(url)
                    || `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`,
                date:       imported.timestamp
                    ? new Date(imported.timestamp).getTime()
                    : Date.now(),
                scroll:     imported.scroll
                    || { top: 0, height: 0, percent: '0%' },
                video:      imported.video
                    || { currentTime: 0, playbackRate: 1, percent: '0%' },
            }

            const result = await storage.setSavedPage(page)
            if (result.error) results.usedLocalFallback = true
            results.success++
        } catch (error) {
            results.failed++
            results.skipped.push({
                location: entry.location,
                reason:   describeImportError(error),
            })
            console.error(
                `Import error at ${entry.location}:`,
                error.message,
                '\nContent:',
                entry.source.substring(0, 100)
            )
        }
    }

    return results
}

function updateImportButton () {
    $('#importButton').disabled = !$('#jsonInput').value.trim()
}

function bindExportControls () {
    for (const input of $$('input[name="exportFormat"]')) {
        input.addEventListener('change', renderExport)
    }
    $('#copy').addEventListener('click', copyExport)
    $('#download').addEventListener('click', downloadExport)
}

async function refreshExport () {
    const buttons = $$('#copy, #download')
    const setDisabled = disabled => buttons.forEach(button => { button.disabled = disabled })
    setDisabled(true)

    try {
        const pages = await storage.sortSavedByLatest()
        exportItems = pages.map(simplifyPage)
        $('#exportSummary').textContent = exportItems.length
            ? `${pluralize(exportItems.length, 'item')} in your reading list.`
            : 'Your reading list is empty.'
        renderExport()
        setDisabled(exportItems.length === 0)
    } catch (error) {
        console.error('Read Later: unable to prepare export.', error)
        $('#exportSummary').textContent = 'The reading list could not be loaded.'
    }
}

function simplifyPage (page) {
    const result = {
        timestamp: new Date(page.date).toISOString(),
        title:     page.title,
        url:       page.url,
    }

    const isDefaultScroll = page.scroll?.top === 0
        && page.scroll?.height === 0
        && page.scroll?.percent === '0%'
    if (!isDefaultScroll) result.scroll = page.scroll

    const isDefaultVideo = page.video?.currentTime === 0
        && page.video?.playbackRate === 1
        && page.video?.percent === '0%'
    if (!isDefaultVideo) result.video = page.video

    return result
}

function renderExport () {
    const format = getChoice('exportFormat')
    $('#json-output').textContent = serializeReadingList(exportItems, format)
    $('#download').textContent = `Download ${format.toUpperCase()}`
}

async function copyExport () {
    const copy = $('#copy')
    try {
        await navigator.clipboard.writeText(getExportOutput())
        // Confirm on the button itself instead of with a separate message.
        clearTimeout(copyResetTimer)
        copy.textContent = 'Copied'
        copy.classList.add('is-done')
        copyResetTimer = setTimeout(() => {
            copy.textContent = 'Copy'
            copy.classList.remove('is-done')
        }, 1600)
    } catch (error) {
        console.error('Read Later: unable to copy export.', error)
        const message = 'Could not copy to the clipboard.'
        setStatus($('#optionsStatus'), message, 'error')
        setTimeout(() => {
            if ($('#optionsStatus').textContent === message) setStatus($('#optionsStatus'), '')
        }, 4000)
    }
}

function downloadExport () {
    const format = getChoice('exportFormat')
    const mimeType = format === 'json'
        ? 'application/json'
        : 'application/x-ndjson'
    const blob = new Blob([getExportOutput()], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')

    link.href = url
    link.download = `reading-list-${new Date().toISOString().split('T')[0]}.${format}`
    link.click()
    URL.revokeObjectURL(url)
}

function getExportOutput () {
    return serializeReadingList(exportItems, getChoice('exportFormat'))
}

function createElement (tag, text) {
    const element = document.createElement(tag)
    element.textContent = text
    return element
}

function setStatus (element, message, type = '') {
    element.classList.remove('success', 'warning', 'error')
    if (type) element.classList.add(type)
    element.textContent = message
}

async function start () {
    setupTooltips()
    bindSidebarNavigation()
    bindOptionControls()
    bindImportControls()
    bindExportControls()

    await Promise.all([
        loadOptions(),
        refreshExport(),
    ])
}

// Module scripts run once the page is parsed, so the form is in place.
start()

import * as storage from '../../modules/chrome/storage.mjs'
import * as generator from './readingItemGenerator.js'
import * as action from '../action.js'
import * as filter from '../filter.js'
import { applySiteFavicon } from '../../modules/favicon.mjs'

const readingList = document.querySelector('#reading-list')

export async function setup () {
    await initDomFromStorage()
    loadSiteFavicons()
    setupItemHoverBehavior()
    observeClippedRows()
    activeFirstLi()
    updateStateOnMouseMove()
    doActionOnMouseClick()
    doActionOnBodyKeyDown()
}

async function initDomFromStorage () {
    const pages = await storage.sortSavedByLatest()
    const oldReadingItems = [...readingList.children]

    pages.filter(page => page.url)
        .map(page => readingList.insertAdjacentHTML('beforeend', generator.renderLiFrom(page, {
            isLocalOverflow: window.localOverflowUrls?.has(page.url),
            hoverMode:       window.options?.itemHoverMode,
        })))

    // This way improve the UX, emptying the list first will flash the screen.
    oldReadingItems.forEach(li => li.remove())
}

function loadSiteFavicons () {
    readingList.querySelectorAll('img[data-site-favicon-src]').forEach(image => {
        const siteFaviconSrc = image.dataset.siteFaviconSrc
        if (!siteFaviconSrc) return

        const siteFavicon = new Image()
        siteFavicon.onload = () => {
            applySiteFavicon(image, siteFavicon.src)
        }
        siteFavicon.src = siteFaviconSrc
    })
}

function setupItemHoverBehavior () {
    readingList.querySelectorAll('a.scroll-title').forEach(anchor => {
        generator.setupTitleScroll(anchor)
    })
    readingList.querySelectorAll('a.mixed-hover').forEach(anchor => {
        generator.setupMixedHover(anchor)
    })
    readingList.querySelectorAll('a[data-tooltip][data-tooltip-detail]').forEach(anchor => {
        generator.setupDetailsTooltip(anchor)
    })
}

// Rows less than half visible past the clipped list padding ignore the
// pointer, so moving toward the status bar can't select a row whose highlight
// is hidden. This covers hover, clicks, and tooltips alike.
let clippedRowObserver

function observeClippedRows () {
    clippedRowObserver?.disconnect()
    const padding = parseFloat(getComputedStyle(readingList).paddingTop)
    clippedRowObserver = new IntersectionObserver(entries => {
        for (const { target, intersectionRatio } of entries) {
            target.classList.toggle('is-clipped', intersectionRatio < 0.5)
        }
    }, {
        root:       readingList,
        rootMargin: `-${padding}px 0px`,
        threshold:  0.5,
    })
    for (const li of readingList.children) clippedRowObserver.observe(li)
}

function activeFirstLi () {
    const li = readingList.querySelector('li')

    if (li) {
        action.reactive(li, 'initial')
        action.scrollTo(li)
    }
}

function updateStateOnMouseMove () {
    // Chrome fires mousemove when the list scrolls under a still pointer,
    // which would steal the selection from gg, G, j, and k.
    let lastPointer
    readingList.addEventListener('mousemove', ({ target, screenX, screenY }) => {
        const li = target.closest('li')
        if (!li) return
        const pointer = `${screenX},${screenY}`
        if (pointer === lastPointer) return
        lastPointer = pointer
        action.reactive(li, 'mouse')
        action.updateRowNumber()
    })
}

function doActionOnMouseClick () {
    readingList.addEventListener('click', event => {
        event.preventDefault()
        // Clicks on the list padding would otherwise open the selected item.
        if (!event.target.closest('li')) return

        try {
            const clickType = filter.getClickType(event, 'readingList')
            const clickAction = filter.getClickAction(clickType)
            clickAction()
        } catch (e) {
            console.log('Catch click action error: ', e, event.target.tagName)
        }
    })
}

function doActionOnBodyKeyDown () {
    document.body.addEventListener('keydown', event => {
        if (event.target.closest('#status-bar, .tooltip-popup')) return
        if (event.key.includes('Arrow')) event.preventDefault()
        const keyBinding = filter.getKeyBinding(event)
        const keyAction = filter.getKeyAction(keyBinding)
        keyAction && keyAction()
    })
}

import * as runtime from '../modules/chrome/runtime.mjs'
import * as localStore from '../modules/localStore/localStore.mjs'
import * as tabs from '../modules/chrome/tabs.mjs'
import { hideTooltipWithin } from '../modules/tooltip.mjs'
import { shouldShowDeleteIcon } from './selectionIcon.mjs'

const activeLi = () => document.querySelector('#reading-list li.active')
const activeUrl = () => activeLi()?.querySelector('a').getAttribute('href')
const visibleLis = () => [...document.querySelectorAll('#reading-list li:not([hidden])')]
const getSessionKey = () => 'deletedSyncUrls'
let lastSelectionInputType = 'initial'

// The durations and easing of jQuery's fadeIn and fadeOut, which these replace.
const FADE = { duration: 400, easing: 'ease-in-out' }

const fadeOut = async li => {
    await li.animate({ opacity: [1, 0] }, FADE).finished
    li.hidden = true
}

const fadeIn = li => {
    if (!li.hidden) return
    li.hidden = false
    li.animate({ opacity: [0, 1] }, FADE)
}

const visibleSibling = (li, direction) => {
    let sibling = li?.[direction]
    while (sibling?.hidden) sibling = sibling[direction]
    return sibling
}

export const open = ({ currentTab = false, active = true }) => {
    if (window.isHidingLi) return // prevents open same instance multiple times
    dele()
    runtime.sendMessage({
        message: 'open',
        data:    {
            url:       activeUrl(),
            currentTab,
            active,
        }
    })
    if (currentTab) window.close()
}

// dele is synonym of delete, delete is a keyword in JavasScript
export const dele = () => {
    if (window.isHidingLi) return // prevents hold d key and the deletion will jump around.
    const li = activeLi()
    if (!li) return
    window.isHidingLi = true
    const url = activeUrl()
    fadeOut(li).then(() => {
        updateTotalNumber()
        moveToPreviousOrNext(li)
        window.isHidingLi = false
    })

    runtime.sendMessage({
        message: 'dele',
        data:    {
            key: getSessionKey(),
            url,
        }
    })
}

export const undo = () => {
    localStore.popArray(getSessionKey()).then(url => {
        const li = [...document.querySelectorAll('#reading-list li')]
            .find(li => li.querySelector('a').getAttribute('href') === url)

        if (li) {
            fadeIn(li)
            reactive(li, 'keyboard')
            scrollTo(li)
        }

        updateRowNumber()
        updateTotalNumber()
    })
}

export const moveTo = (direction, inputType = 'keyboard') => {
    const li = {
        previous: () => visibleSibling(activeLi(), 'previousElementSibling'),
        next:     () => visibleSibling(activeLi(), 'nextElementSibling'),
        top:      () => visibleLis()[0],
        bottom:   () => visibleLis().at(-1),
    }[direction]()

    if (li) {
        reactive(li, inputType)
        scrollTo(li)
    }

    updateRowNumber()
}

export const copyUrl = async () => {
    const li = activeLi()
    if (!li) return
    li.animate({ opacity: [1, 0, 1, 0, 1] }, { duration: 400 })
    await navigator.clipboard.writeText(activeUrl())
}

export const question = () => window.open(
    'https://github.com/willbchang/chrome-read-later#readme')

export const reactive = (li, inputType = 'initial') => {
    const previousLi = activeLi()
    if (previousLi !== li) {
        if (previousLi) {
            hideTooltipWithin(previousLi)
            restoreFavicon(previousLi)
            previousLi.classList.remove('active')
        }
        li.classList.add('active')
    }

    lastSelectionInputType = inputType
    updateSelectedIcon(li, inputType)
}

const restoreFavicon = li => {
    const image = li.querySelector('img')
    if (!image) return

    if (image.dataset.faviconSrc) image.src = image.dataset.faviconSrc
    delete image.dataset.deleteAction
}

const updateSelectedIcon = (li, inputType) => {
    restoreFavicon(li)
    if (shouldShowDeleteIcon(
        window.options?.selectedItemIconMode ?? 'always',
        inputType
    )) showDeleteIcon(li)
}

const showDeleteIcon = li => {
    const image = li.querySelector('img')
    if (!image) return

    if (!image.dataset.faviconSrc) image.dataset.faviconSrc = image.src
    image.dataset.deleteAction = 'true'
    image.src = '../icons/delete-black.svg'
}

export const scrollTo = (li) => {
    li.scrollIntoView({ block: 'nearest' })
}

export const updateTotalNumber = () => updateCount()

export const updateRowNumber = () => updateCount()

const countSeparators = { slash: ' / ', colon: ':' }

const updateCount = () => {
    const items = visibleLis()
    const row = items.indexOf(activeLi()) + 1
    const total = items.length
    const separator = countSeparators[window.options?.countFormat ?? 'slash']
    const count = document.querySelector('#count')
    if (!count) return

    count.querySelector('#row').textContent = row
    count.querySelector('#total').textContent = total
    count.dataset.format = separator ? 'position' : 'total'
    count.querySelector('.count-separator').textContent = separator ?? ''

    const local = items.filter(li => li.classList.contains('local-overflow')).length
    const synced = total - local
    const label = separator ? `Item ${row} of ${total}` : `${total} items`
    const detail = local
        ? `${synced} synced across devices\n${local} on this device only (sync storage full)`
        : 'All synced across devices'
    count.classList.toggle('has-local', local > 0)
    count.setAttribute('aria-label', `${label}. ${detail.replace('\n', ', ')}`)
    count.dataset.tooltip = label
    count.dataset.tooltipDetail = detail
}

const moveToPreviousOrNext = li => {
    // The reading list is sort by the latest, the id is the timestamp,
    //  so the current id should be larger than last li, otherwise itself
    //  is the last li.
    const isLastLi = li.id < visibleLis().at(-1)?.id
    isLastLi
        ? moveTo('previous', lastSelectionInputType)
        : moveTo('next', lastSelectionInputType)
}

export async function archive () {
    if (!window.options?.archiveMode) return
    const archiveUrl = chrome.runtime.getURL('archive/archive.html')
    await tabs.create(archiveUrl, true)
    window.close()
}

export function options () {
    const optionsUrl = chrome.runtime.getURL('options/options.html')
    tabs.create(optionsUrl, true)
}

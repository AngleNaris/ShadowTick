import {
  splitLyricWords, wordTimingStatus, distributeWords, fillWordTimes,
  mergeAiWordDraft, pasteWordRhythm, placeWords, mergeWords, splitWordAt,
  resizeWord, shiftWords,
} from '../src/lib/wordTiming.ts'

export const wordHelp = 'words LINES.json PATCH.json   Apply ordered word-timing actions. Each patch selects a zero-based line and op: distribute, fill, place(first,last,at), shift(first,last,delta), resize(index,edge,value), split(index,offset[,at]), merge(first,last), paste(sourceLine), ai(words[,replace]), review(first,last). Times use milliseconds relative to line start. Use - for one input. Returns editable lines.'

function integer(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('Invalid ' + label)
  return value
}
export function editWords(lines, patches) {
  if (!Array.isArray(patches)) throw Error('Expected an array of word edits')
  for (const p of patches) {
    const line = lines[integer(p?.line, 'line', 0, lines.length - 1)]
    const duration = line.endMs - line.startMs
    if (!Number.isSafeInteger(duration) || duration < 1) throw Error('Set the line timing first')
    const words = line.words ?? splitLyricWords(line.text)
    const idx = (v, label) => integer(v, label, 0, words.length - 1)
    const ms = (v, label) => integer(v, label, 0, duration)
    let next
    switch (p.op) {
      case 'distribute': next = distributeWords(words, duration); break
      case 'fill': next = fillWordTimes(words, duration); break
      case 'resize':
        if (!['start','end','join'].includes(p.edge)) throw Error('Unknown edge')
        next = resizeWord(words, idx(p.index,'index'), p.edge, ms(p.value,'value'), duration)
        break
      case 'split':
        next = splitWordAt(words, idx(p.index,'index'), integer(p.offset,'offset',1,words[p.index].text.length), p.at === undefined ? undefined : ms(p.at,'at'))
        break
      case 'ai':
        if (!Array.isArray(p.words) || p.words.some(w => !w || typeof w.text !== 'string') ||
          p.words.map(w => w.text).join('') !== line.text || wordTimingStatus({...line, words:p.words}) === 'invalid' ||
          (p.replace !== undefined && typeof p.replace !== 'boolean')) throw Error('Invalid AI word draft')
        next = mergeAiWordDraft(line,p.words,p.replace)
        break
      case 'paste':
        next = pasteWordRhythm(lines[integer(p.sourceLine,'sourceLine',0,lines.length-1)],line)
        if (!next) throw Error('Source and target rhythms are incompatible')
        break
      default: {
        const first = idx(p.first,'first'), last = integer(p.last,'last',first,words.length-1)
        if (p.op === 'place') next = placeWords(words,first,last,ms(p.at,'at'),duration)
        else if (p.op === 'shift') next = shiftWords(words,first,last,integer(p.delta,'delta',-duration,duration),duration)
        else if (p.op === 'merge') next = mergeWords(words,first,last)
        else if (p.op === 'review') next = words.map((w,i) => i>=first && i<=last ? {...w,review:false} : w)
        else throw Error('Unknown word action')
      }
    }
    if (next === words && ['split','merge'].includes(p.op)) throw Error('Word boundary cannot be edited')
    if (wordTimingStatus({...line,words:next}) === 'invalid') throw Error('Invalid word timing')
    line.words = next
  }
  return lines
}

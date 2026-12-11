import assert from 'node:assert/strict'

// Run against the full editor in the isolated performance fixture's browser context.
export async function checkProjects(page, origin) {
  await page.addInitScript(() => {
    window.pending = []
    window.cancelled = []
    window.shadowtickDesktop = {
      getPathForFile: () => 'C:/fixture.wav',
      onAiProgress: () => () => {}, onModelProgress: () => () => {},
      getModelStatus: async () => ({ packages: [] }), getAppInfo: async () => ({ version: 'test' }),
      selectMediaFile: async () => 'C:/fixture.wav',
      alignLyrics: request => new Promise(resolve => window.pending.push({ request, resolve })),
      cancelAlignment: async id => {
        window.cancelled.push(id)
        await new Promise(resolve => { window.releaseCancel = resolve })
      },
      onFlushRequest: fn => { window.flush = fn; return () => { delete window.flush } },
    }
  })
  await page.goto(origin)
  const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true })
  const open = async name => {
    await button('最近编辑').click()
    await page.locator('.recent-menu button').filter({ hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.recent-menu').getAttribute('aria-hidden') === 'true')
  }
  const edit = async text => {
    await page.locator('.timing-line strong').first().dblclick()
    const input = page.locator('.timing-line-editor')
    await input.fill(text)
    await input.press('Enter')
  }
  const finish = index => page.evaluate(i => {
    const { request, resolve } = window.pending[i]
    resolve({ aligned: [{ id: request.lines[0].id, startMs: 0, endMs: 200, confidence: 1 }], backend: 'test' })
  }, index)
  await open('Performance fixture')
  await page.waitForFunction(() => document.querySelector('audio')?.duration === 30)
  await button('快速打轴').click()
  await button('AI 对齐').click()
  await page.waitForFunction(() => window.pending.length === 1)
  await edit('保留我的编辑')
  await finish(0)
  await page.getByText(/歌词或时间已修改/).waitFor()
  assert.equal(await button('应用草稿').count(), 0)
  await button('关闭提示').click()
  await button('重试 AI 对齐').click()
  await page.waitForFunction(() => window.pending.length === 2)
  await finish(1)
  await button('应用草稿').waitFor()
  await edit('已生成后再修改')
  await button('应用草稿').click()
  assert.equal(await page.locator('.timing-line strong').first().innerText(), '已生成后再修改')
  await button('关闭提示').click()
  await button('开始播放').click()
  await button('暂停播放').waitFor()
  await edit('播放中已保存')
  await page.waitForFunction(async () => {
    const storage = await import('/src/lib/recentSessions.ts')
    return (await storage.getRecentSession('ui')).lines[0].text === '播放中已保存'
  })
  await button('暂停播放').click()
  await button('AI 对齐').click()
  await page.waitForFunction(() => window.pending.length === 3)
  await page.locator('input[accept^=".txt"]').setInputFiles({ name: 'plain.txt', mimeType: 'text/plain', buffer: Buffer.from('新工程') })
  await page.locator('.timing-line strong').filter({ hasText: '新工程' }).first().waitFor()
  await finish(2)
  assert.equal(await page.evaluate(() => window.cancelled.length), 1)
  assert.ok(await button('正在停止 AI 对齐').isDisabled())
  await page.evaluate(() => window.releaseCancel())
  await button('AI 对齐').waitFor()
  await button('检查导出').click()
  await button('SRT').waitFor()
  assert.ok(await button('SRT').isDisabled())
  assert.match(await page.locator('.project-notice').innerText(), /打轴/)
  await open('Performance fixture')
  await page.waitForFunction(() => document.querySelector('.export-lyrics-preview button')?.textContent === '播放中已保存')
  assert.ok(await button('撤销').isDisabled())
  await page.keyboard.press('Control+z')
  assert.equal(await page.locator('.export-lyrics-preview button').first().innerText(), '播放中已保存')
  await button('快速打轴').click()
  await edit('新工程内的一次编辑')
  await page.locator('.timing-line').first().focus()
  await page.keyboard.press('Control+z')
  await page.waitForFunction(() => document.querySelector('.timing-line strong')?.textContent === '播放中已保存')
  assert.ok(await button('撤销').isDisabled())
  await button('检查导出').click()
  await button('设置').click()
  await page.locator('dialog[open]').waitFor()
  await page.locator('dialog[open] button').first().press('Delete')
  await page.keyboard.press('Escape')
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.export-lyrics-preview button').count(), 100)

  // Hold the old worker response until after the imported project replaces its media.
  await page.evaluate(() => {
    window.Worker = class {
      postMessage() { window.oldWorker = this }
      terminate() { this.stopped = true }
    }
  })
  const bytes = await page.evaluate(async () => {
    const storage = await import('/src/lib/recentSessions.ts')
    return [...new Uint8Array(await (await storage.getRecentSession('ui')).mediaBlob.arrayBuffer()).slice(0, 16044)]
  })
  const wav = Buffer.from(bytes)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.writeUInt32LE(wav.length - 44, 40)
  await page.evaluate(() => {
    window.decodes = []
    window.copies = 0
    window.AudioContext = class {
      decodeAudioData() {
        return new Promise(resolve => window.decodes.push(() => resolve({
          duration: 1, numberOfChannels: 1, sampleRate: 8000,
          getChannelData() { window.copies++; return new Float32Array(8000) },
        })))
      }
      close() {}
    }
  })
  const selectAudio = async name => {
    const before = await page.locator('audio').getAttribute('src')
    await page.locator('input[accept^="audio"]').setInputFiles({ name, mimeType: 'audio/wav', buffer: wav })
    await page.waitForFunction(old => document.querySelector('audio')?.getAttribute('src') !== old, before)
  }
  await selectAudio('第一首.wav')
  await page.waitForFunction(() => window.decodes.length === 1)
  await selectAudio('第二首.wav')
  await selectAudio('第三首.wav')
  assert.equal(await page.evaluate(() => window.decodes.length), 1)
  await page.evaluate(() => window.decodes[0]())
  await page.waitForFunction(() => window.decodes.length === 2)
  assert.equal(await page.evaluate(() => window.copies), 0)
  await page.evaluate(() => window.decodes[1]())
  await page.waitForFunction(() => window.oldWorker)
  assert.equal(await page.evaluate(() => window.copies), 1)
  const state = { version: 1, outputBaseName: 'long', pasteText: '', durationMs: 180000,
    lines: [{ id: 'long', text: '三分钟以后', startMs: 190000, endMs: 192000, source: 'manual' }],
    timedIds: ['long'], waveform: [], spectrum: [] }
  await page.locator('input[accept^=".shadowlrc"]').setInputFiles({
    name: 'long.shadowlrc', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(state)),
  })
  await page.waitForFunction(() => window.oldWorker.stopped)
  await page.evaluate(() => window.oldWorker.onmessage({ data: { type: 'result', analysis: { waveform: [[[0, 1]]], spectrum: [[1]] } } }))
  await page.getByText('三分钟以后', { exact: true }).first().waitFor({ state: 'attached' })
  assert.ok(await button('SRT').isEnabled())
  assert.ok(await page.evaluate(() => window.flush()))
  assert.deepEqual(await page.evaluate(async () => {
    const storage = await import('/src/lib/recentSessions.ts')
    const recent = (await storage.listRecentSessions()).find(s => s.outputBaseName === 'long')
    const saved = await storage.getRecentSession(recent.id)
    return [saved.timedIds, saved.waveform.length, saved.spectrum.length, saved.mediaBlob]
  }), [['long'], 0, 0, null])
  console.log('Full editor: AI races, playback autosave, export gate, history reset, dialog, long timing and worker isolation passed')
}

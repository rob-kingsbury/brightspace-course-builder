/**
 * app.js — browser adapter over the shared generator core.
 *
 * Mirror of the Node CLI adapter (scripts/generate.js): parse YAML, run
 * BrightspaceCore.build(), BOM-prefix each file, zip with JSZip, download. No
 * network, no upload. This scaffold drives the engine from a textarea; the
 * step-by-step form UI replaces the textarea later and feeds the same pipeline.
 */
(function () {
  'use strict';

  // Starter config, inlined so the page works offline (file:// can't fetch).
  const EXAMPLE = [
    'course:',
    '  title: "Sample Media Course"',
    '  code: "IMM1000"',
    '  language: en-ca',
    '',
    'modules:',
    '  - title: "Week 1 — Introduction"',
    '    description: "Course orientation and setup."',
    '    topics:',
    '      - title: "Week 1 Overview"',
    '      - title: "Software Setup"',
    '  - title: "Week 2 — Fundamentals"',
    '    topics:',
    '      - title: "Week 2 Overview"',
    '',
    'announcements:',
    '  - headline: "Welcome to the course"',
    '    content: "<p>Welcome! Read the syllabus and introduce yourself.</p>"',
    '',
    'rubrics:',
    '  - key: standard',
    '    name: "Standard Assignment Rubric"',
    '    criteria: ["Technical execution", "Creativity", "Meets brief"]',
    '',
    'dropboxes:',
    '  - name: "Assignment 1 — Concept"',
    '    category: "Assignments"',
    '    out_of: 100',
    '    rubric: standard',
    '',
    'discussions:',
    '  - title: "Introductions"',
    '    topics:',
    '      - title: "Introduce yourself"',
    '        graded: true',
    '        out_of: 10',
    '        category: "Participation"',
    '',
  ].join('\n');

  const $ = (id) => document.getElementById(id);
  const cfgEl = $('cfg');
  const statusEl = $('status');

  function setStatus(msg, kind) {
    statusEl.textContent = msg;
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  // Build a downloadable .zip Blob from the core's { filename: body } map.
  // Mirrors the CLI's writeZip: every file gets a UTF-8 BOM prefix.
  function buildZipBlob(files) {
    const zip = new JSZip();
    for (const name in files) {
      if (Object.prototype.hasOwnProperty.call(files, name)) {
        zip.file(name, BrightspaceCore.BOM + files[name]);
      }
    }
    return zip.generateAsync({ type: 'blob' });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function generate() {
    try {
      setStatus('Generating...');
      const cfg = jsyaml.load(cfgEl.value);
      const files = BrightspaceCore.build(cfg); // validates internally
      const blob = await buildZipBlob(files);
      // Generic default name; the form UI will let the user name it later.
      const filename = BrightspaceCore.DEFAULT_BASENAME + '.zip';
      downloadBlob(blob, filename);
      setStatus(`Built ${Object.keys(files).length} files. Downloaded ${filename}`, 'ok');
    } catch (e) {
      setStatus('Error: ' + e.message, 'err');
    }
  }

  $('generate').addEventListener('click', generate);
  $('reset').addEventListener('click', () => {
    cfgEl.value = EXAMPLE;
    setStatus('');
  });

  cfgEl.value = EXAMPLE;
})();

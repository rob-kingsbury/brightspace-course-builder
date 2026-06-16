/**
 * generator.js — the pure Brightspace package generator core.
 *
 * Environment-agnostic: no fs, no path, no zip library, no YAML parser. Input is
 * a plain config object (the parsed YAML / the UI's form model); output is a
 * { filename: body } map of raw file contents. Adapters (Node CLI, browser app)
 * own the I/O: reading config, BOM-prefixing, and zipping.
 *
 * Loaded as a UMD module so the SAME source runs in Node (require) and the
 * browser (window.BrightspaceCore via <script>), with no build step.
 *
 * Every XML shape is modeled on a known-good D2L export and the project's
 * documented package schema, NOT guessed.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BrightspaceCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // UTF-8 BOM. D2L exports carry it on every XML file; adapters prepend it at
  // zip-write time, so it is exported for reuse rather than baked into bodies.
  const BOM = '﻿';

  // Generic default download name. Deliberately NOT derived from the course
  // code/title (which would leak identifiers like a program prefix into the
  // filename). Adapters / the UI can override with a user-supplied name.
  const DEFAULT_BASENAME = 'brightspace-package';

  // UUID v4 from getRandomValues. Deliberately NOT crypto.randomUUID(): that API
  // is gated to secure contexts and is undefined on file:// pages in some
  // browsers, which would break the offline single-file build. getRandomValues
  // works in insecure contexts and in Node (global Web Crypto).
  function uuid4() {
    const b = new Uint8Array(16);
    (globalThis.crypto || (typeof self !== 'undefined' && self.crypto)).getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; // version 4
    b[8] = (b[8] & 0x3f) | 0x80; // variant 10xx
    const h = [];
    for (let i = 0; i < 16; i++) h.push(b[i].toString(16).padStart(2, '0'));
    return (
      h[0] + h[1] + h[2] + h[3] + '-' + h[4] + h[5] + '-' + h[6] + h[7] + '-' +
      h[8] + h[9] + '-' + h[10] + h[11] + h[12] + h[13] + h[14] + h[15]
    ).toUpperCase();
  }
  const guid = () => uuid4();

  // --- text helpers ---------------------------------------------------------

  // XML-entity-escaped HTML inside a tool field (news content, dropbox
  // instructions, module description, rubric cell text).
  function xmlEscape(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Plain XML attribute value (titles, names).
  function attr(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Text inside an XML element (forum/topic titles).
  function text(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function slugify(s, fallback) {
    const out = String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return out || fallback;
  }

  // out_of fields in dropbox/grades use a 9-decimal-place float string.
  function points(n) {
    return Number(n || 0).toFixed(9);
  }

  // --- ID allocator ---------------------------------------------------------
  // One source of truth so the identifier / d2l_2p0:id / resource_code chains
  // stay consistent across every file in the package.
  function createIds() {
    const prefix = guid();
    let num = 1001;   // generic numeric identifiers (unique across the manifest)
    let d2l = 10;     // d2l_2p0:id, sequential from 10
    let level = 9001; // rubric level_id, unique across the WHOLE rubrics file
    return {
      prefix,
      num: () => num++,
      d2l: () => d2l++,
      level: () => level++,
      rcode: (n) => `${prefix}-${n}`,
    };
  }

  // --- config validation (no I/O) -------------------------------------------
  // Adapters parse YAML / build the form model, then pass the object here.
  function validateConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') {
      throw new Error('Course config is empty or not a map');
    }
    if (!cfg.course || !cfg.course.title) {
      throw new Error('Config must define course.title');
    }
    for (const key of ['modules', 'announcements', 'dropboxes', 'discussions', 'rubrics']) {
      if (cfg[key] == null) cfg[key] = [];
      if (!Array.isArray(cfg[key])) {
        throw new Error(`Config section "${key}" must be a list`);
      }
    }
    return cfg;
  }

  // --- builders -------------------------------------------------------------

  // Content modules + topic HTML stubs.
  function buildContent(cfg, ids, templateStub) {
    const items = [];
    const resources = [];
    const files = {};
    const usedSlugs = new Set();

    cfg.modules.forEach((mod, mi) => {
      const modId = ids.num();
      const modRes = `RES_CONTENT_${modId}`;
      const topicXml = [];

      (mod.topics || []).forEach((topic, ti) => {
        const tId = ids.num();
        const tRes = `RES_CONTENT_${tId}`;
        let slug = slugify(topic.title, `module-${mi + 1}-topic-${ti + 1}`);
        while (usedSlugs.has(slug)) slug = `${slug}-${tId}`;
        usedSlugs.add(slug);

        const filePath = `content/${slug}.html`;
        const body = topic.body != null
          ? topic.body
          : templateStub(topic.title || 'Topic', mod.title || 'Module');
        files[filePath] = htmlDoc(topic.title || 'Topic', body);

        topicXml.push(
          `<item identifier="${tId}" identifierref="${tRes}" d2l_2p0:id="${ids.d2l()}" ` +
          `d2l_2p0:resource_code="${ids.rcode(tId)}" description="" completion_type="2" ` +
          `d2l_2p0:ai_human_origin="0"><title>${text(topic.title)}</title></item>`
        );
        // manifest resource uses a backslash path (D2L Windows export artifact);
        // the ZIP entry key stays a forward slash.
        resources.push(
          `<resource identifier="${tRes}" type="webcontent" d2l_2p0:material_type="content" ` +
          `d2l_2p0:link_target="" href="${filePath.replace(/\//g, '\\')}" title="" />`
        );
      });

      const desc = mod.description ? ` description="${xmlEscape(mod.description)}"` : ' description=""';
      items.push(
        `<item identifier="${modId}" identifierref="${modRes}" d2l_2p0:id="${ids.d2l()}" ` +
        `d2l_2p0:resource_code="${ids.rcode(modId)}"${desc} completion_type="2" ` +
        `d2l_2p0:ai_human_origin="0"><title>${text(mod.title)}</title>${topicXml.join('')}</item>`
      );
      resources.push(
        `<resource identifier="${modRes}" type="webcontent" d2l_2p0:material_type="contentmodule" ` +
        `d2l_2p0:link_target="" href="" title="" />`
      );
    });

    return { items, resources, files };
  }

  function htmlDoc(title, bodyHtml) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${text(title)}</title>
</head>
<body>
${bodyHtml}
</body>
</html>`;
  }

  function defaultStub(topicTitle) {
    return `  <h1>${text(topicTitle)}</h1>
  <h2>Learning Objectives</h2>
  <ul>
    <li>[Objective 1]</li>
    <li>[Objective 2]</li>
  </ul>
  <h2>Topics Covered</h2>
  <p>[Instructor fills in.]</p>`;
  }

  // news_d2l.xml — announcements.
  function buildNews(cfg, ids) {
    if (!cfg.announcements.length) return null;
    const itemsXml = cfg.announcements.map((a) => {
      const dateTag = a.date ? `<date_start>${attr(a.date)}</date_start>` : '';
      return `<item id="${ids.num()}"><headline>${text(a.headline)}</headline>` +
        `<content text_type="text/html">${xmlEscape(a.content)}</content>` +
        `<show_date_posted>${a.show_date_posted ? 'True' : 'False'}</show_date_posted>` +
        `<is_global>False</is_global><is_draft>${a.draft ? 'True' : 'False'}</is_draft>` +
        `<only_show_in_course>False</only_show_in_course><sort_order>0</sort_order>${dateTag}</item>`;
    }).join('');
    return `<news>${itemsXml}</news>`;
  }

  // Rubrics: returns { xml, byKey: {key -> integer id} } or null.
  function buildRubrics(cfg, ids) {
    if (!cfg.rubrics.length) return null;
    const byKey = {};
    const rubricXml = cfg.rubrics.map((r, ri) => {
      const rid = ri + 1; // integer id, referenced by tools
      if (r.key) byKey[r.key] = rid;
      byKey[r.name] = rid; // also addressable by name

      const levels = (r.levels && r.levels.length) ? r.levels : [
        { name: 'Not met', value: 0 },
        { name: 'Partially met', value: 2 },
        { name: 'Fully met', value: 4 },
      ];
      const criteria = (r.criteria && r.criteria.length) ? r.criteria : ['Criterion 1'];

      // Each level gets a globally-unique level_id. sort_order: highest value first.
      const levelDefs = levels.map((lv, i) => ({ ...lv, id: ids.level(), sort: levels.length - i }));

      const levelSet =
        `<level_set><levels>` +
        levelDefs.map((lv) =>
          `<level name="${attr(lv.name)}" sort_order="${lv.sort}" ` +
          `level_value="${points(lv.value)}" level_id="${lv.id}" />`
        ).join('') +
        `</levels></level_set>`;

      const criteriaXml =
        `<criteria>` +
        criteria.map((c, ci) => {
          const cells = levelDefs.map((lv) =>
            `<cell level_id="${lv.id}" cell_value=""><description text_type="text/html">` +
            `<text>${xmlEscape('<p>' + lv.name + '</p>')}</text></description>` +
            `<feedback text_type="text"><text /></feedback></cell>`
          ).join('');
          const cName = typeof c === 'string' ? c : c.name;
          return `<criterion name="${attr(cName)}" sort_order="${ci + 1}"><cells>${cells}</cells></criterion>`;
        }).join('') +
        `</criteria>`;

      // Overall bands mirror the level definitions (ascending range starts).
      const overall =
        `<overall_level_set><overall_levels>` +
        levelDefs.map((lv) =>
          `<overall_level name="${attr(lv.name)}" sort_order="${lv.sort}" ` +
          `range_start_value="${points(lv.value)}"><description text_type="text"><text /></description>` +
          `<feedback text_type="text"><text /></feedback></overall_level>`
        ).join('') +
        `</overall_levels></overall_level_set>`;

      return `<rubric id="${rid}" resource_code="${ids.rcode(ids.num())}" name="${attr(r.name)}" ` +
        `type="1" scoring_method="2" display_levels_in_des_order="True" state="0" visibility="0" ` +
        `uses_overall_score="True" has_manual_alignment="False" score_visible_to_assessed_users="True" ` +
        `enabled_feedback_copy="False" usage_restrictions="Competency,ePortfolio">` +
        `<description text_type="text/html"><text>${xmlEscape('<p>' + (r.description || r.name) + '</p>')}</text></description>` +
        `<criteria_groups><criteria_group name="Criteria" sort_order="1">${levelSet}${criteriaXml}</criteria_group></criteria_groups>` +
        `${overall}</rubric>`;
    }).join('');

    return { xml: `<rubrics schemaversion="v2011">${rubricXml}</rubrics>`, byKey };
  }

  // Resolve a rubric reference (key or name) to its integer id, or null.
  function rubricId(ref, rubrics) {
    if (ref == null || !rubrics) return null;
    const id = rubrics.byKey[ref];
    if (id == null) throw new Error(`Unknown rubric reference: "${ref}"`);
    return id;
  }

  // Grade book accumulator. Tools register categories + items here; we emit
  // grades_d2l.xml at the end. Weights default to 0 (instructor fills in).
  function createGradebook(ids) {
    const categories = new Map(); // name -> { name, id, identifier, weight, sort }
    const items = [];
    let catSort = 1;
    let itemSort = 1;

    function category(name, weight) {
      if (!name) return null;
      if (!categories.has(name)) {
        const identifier = ids.num();
        categories.set(name, { name, id: ids.num(), identifier, weight: 0, sort: catSort++ });
      }
      const cat = categories.get(name);
      if (weight != null) cat.weight = weight; // last explicit weight wins
      return cat;
    }

    // Register a gradeable tool. Returns the grade item's resource_code so the
    // tool can point its grade_item attribute at it.
    function item(name, outOf, categoryName, weight) {
      const cat = category(categoryName, weight);
      const id = ids.num();
      const rcode = ids.rcode(id);
      items.push({
        id,
        identifier: ids.num(),
        rcode,
        categoryIdentifier: cat ? cat.identifier : null,
        name,
        outOf: Number(outOf || 0),
        sort: itemSort++,
      });
      return rcode;
    }

    function xml() {
      if (!items.length && !categories.size) return null;
      const cats = [...categories.values()].map((c) =>
        `<category id="${c.id}" identifier="${c.identifier}"><name>${text(c.name)}</name>` +
        `<short_name /><sort_order>${c.sort}</sort_order><show_average>false</show_average>` +
        `<show_distribution>false</show_distribution><description text_type="text/html" is_displayed="false" />` +
        `<is_active>true</is_active><scoring><weight>${c.weight}</weight><can_exceed_weight>false</can_exceed_weight>` +
        `<WeightDistributionType>1</WeightDistributionType><is_auto_pointed>false</is_auto_pointed>` +
        `<high_non_bonus_drop>0</high_non_bonus_drop><low_non_bonus_drop>0</low_non_bonus_drop>` +
        `<max_item_points>0</max_item_points><exclude_from_final_grade_calc>false</exclude_from_final_grade_calc></scoring></category>`
      ).join('');

      const its = items.map((it) =>
        `<item id="${it.id}" identifier="${it.identifier}" dates_in_calendar="false" resource_code="${it.rcode}">` +
        (it.categoryIdentifier != null ? `<category_id>${it.categoryIdentifier}</category_id>` : '') +
        `<name>${text(it.name)}</name><short_name /><sort_order>${it.sort}</sort_order>` +
        `<show_average>false</show_average><show_distribution>false</show_distribution>` +
        `<description text_type="text/html" is_displayed="false" /><type_id>1</type_id><is_active>true</is_active>` +
        `<scoring><can_exceed_weight>false</can_exceed_weight><out_of>${it.outOf}</out_of><is_bonus>false</is_bonus>` +
        `<max_grade>${it.outOf}</max_grade><exclude_from_final_grade_calc>false</exclude_from_final_grade_calc>` +
        `<is_milestone_grade>false</is_milestone_grade></scoring></item>`
      ).join('');

      return `<?xml version="1.0" encoding="UTF-8"?><grades xmlns:d2l_2p0="http://desire2learn.com/xsd/d2lcp_v2p0"><schemes />` +
        `<configuration><calculation_options auto_update_final_grade="1" grading_system="1" ` +
        `include_empty_grades_in_final="0" release_adjusted_grade="0" auto_release_final_grade="0" />` +
        `<org_unit_display_options decimals_displayed="2" show_points="1" show_colour="0" show_symbol="1" ` +
        `show_weighted="1" decimals_displayed_my_grades="2" max_characters="50" show_final_grade_calc="0" /></configuration>` +
        `<categories>${cats}</categories><items>${its}</items></grades>`;
    }

    return { item, category, xml };
  }

  // dropbox_d2l.xml — assignment folders grouped into categories.
  function buildDropboxes(cfg, ids, rubrics, gradebook) {
    if (!cfg.dropboxes.length) return null;
    const catGroups = new Map(); // category name -> [folderXml]
    cfg.dropboxes.forEach((d) => {
      const folderId = ids.num();
      const folderRcode = ids.rcode(ids.num());
      const catName = d.category || 'Assignments';
      const gradeRcode = gradebook.item(d.name, d.out_of, catName, d.weight);
      const rid = rubricId(d.rubric, rubrics);

      const assoc = rid != null
        ? `<d2l_2p0:associations><d2l_2p0:rubric isDefault="false">${rid}</d2l_2p0:rubric></d2l_2p0:associations>`
        : '';
      const due = d.due ? `<date_due>${attr(d.due)}</date_due>` : '';

      const folder =
        `<folder name="${attr(d.name)}" id="${folderId}" submission_type="1" completion_type="0" ` +
        `allowable_file_type="0" folder_type="2" sort_order="1" out_of="${points(d.out_of)}" ` +
        `grade_item="${gradeRcode}" folder_is_retricted="false" files_per_submission="0" submissions="2" ` +
        `ai_human_origin="0" resource_code="${folderRcode}" is_hidden="false" is_anonymous="false">` +
        `${assoc}<blti xmlns="asset_processors" />` +
        `<instructions text_type="text/html"><text>${xmlEscape(d.instructions || '')}</text></instructions>${due}</folder>`;

      if (!catGroups.has(catName)) catGroups.set(catName, []);
      catGroups.get(catName).push(folder);
    });

    let catSort = 1;
    const catsXml = [...catGroups.entries()].map(([name, folders]) =>
      `<category name="${attr(name)}" sort_order="${catSort++}" id="${ids.num()}">${folders.join('')}</category>`
    ).join('');

    return `<?xml version="1.0" encoding="UTF-8"?><dropbox xmlns:d2l_2p0="http://desire2learn.com/xsd/d2lcp_v2p0">${catsXml}</dropbox>`;
  }

  // discussion_d2l_{N}.xml — one file per forum. Returns [{ file, xml }].
  function buildDiscussions(cfg, ids, rubrics, gradebook) {
    return cfg.discussions.map((forum, fi) => {
      const forumId = ids.num();
      const topicsXml = (forum.topics || []).map((t, ti) => {
        const topicId = ids.num();
        const rid = rubricId(t.rubric, rubrics);
        const assoc = rid != null
          ? `<d2l_2p0:associations><d2l_2p0:rubric>${rid}</d2l_2p0:rubric></d2l_2p0:associations>`
          : '';
        // Gradeable discussion topics register a grade item (no grade_item attr
        // exists on topics; the link is the rubric + manual gradebook entry).
        if (t.graded) gradebook.item(t.title, t.out_of, t.category || 'Discussions', t.weight);
        const desc = t.prompt ? `<description>${xmlEscape(t.prompt)}</description>` : '';
        return `<topic id="${topicId}" resource_code="${ids.rcode(topicId)}">${assoc}<properties>` +
          `<ai_human_origin>0</ai_human_origin><allow_anon>False</allow_anon><display_order>${ti + 1}</display_order>` +
          `<is_hidden>False</is_hidden><requires_approval>False</requires_approval>` +
          `<must_post_to_participate>False</must_post_to_participate><is_auto_score>False</is_auto_score>` +
          `<include_nonscored_values>False</include_nonscored_values><rating_type_id>0</rating_type_id>` +
          `<has_group_restrictions>False</has_group_restrictions><uses_group_restrictions>False</uses_group_restrictions>` +
          `</properties><content><title>${text(t.title)}</title>${desc}</content></topic>`;
      }).join('');

      const fDesc = forum.description ? `<description>${xmlEscape(forum.description)}</description>` : '';
      const xml = `<?xml version="1.0" encoding="UTF-8"?><discussion xmlns:d2l_2p0="http://desire2learn.com/xsd/d2lcp_v2p0">` +
        `<forum id="${forumId}" resource_code="${ids.rcode(forumId)}"><properties><allow_anon>False</allow_anon>` +
        `<display_order>${fi + 1}</display_order><is_hidden>False</is_hidden><requires_approval>False</requires_approval>` +
        `<must_post_to_participate>False</must_post_to_participate><show_description_in_topics>False</show_description_in_topics>` +
        `<has_group_restrictions>False</has_group_restrictions><uses_group_restrictions>False</uses_group_restrictions>` +
        `</properties><content><title>${text(forum.title)}</title>${fDesc}</content><topics>${topicsXml}</topics></forum></discussion>`;

      return { file: `discussion_d2l_${fi + 1}.xml`, xml };
    });
  }

  // imsmanifest.xml — ties everything together.
  function buildManifest(cfg, ids, contentItems, contentResources, toolResources) {
    const orgUnit = guid();
    const code = cfg.course.code || 'COURSE';
    const lang = cfg.course.language || 'en-ca';

    const resources =
      `<resource identifier="${orgUnit}" type="webcontent" d2l_2p0:material_type="orgunitconfig" ` +
      `d2l_2p0:link_target="" href="orgunitconfig\\orgunitconfig.xml" title="" />` +
      contentResources.join('') +
      toolResources.join('');

    const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="D2L_${attr(code)}" xmlns:d2l_2p0="http://desire2learn.com/xsd/d2lcp_v2p0" xmlns:scorm_1p2="http://www.adlnet.org/xsd/adlcp_rootv1p2" xmlns:imsmd="http://www.imsglobal.org/xsd/imsmd_rootv1p2p1" xmlns="http://www.imsglobal.org/xsd/imscp_v1p1">
    <metadata>
        <imsmd:lom>
            <imsmd:general>
                <imsmd:title>
                    <imsmd:langstring xml:lang="${attr(lang)}">${text(cfg.course.title)}</imsmd:langstring>
                </imsmd:title>
                <imsmd:keyword>
                    <imsmd:langstring xml:lang="${attr(lang)}">${text(code)}</imsmd:langstring>
                </imsmd:keyword>
                <imsmd:language>${attr(lang)}</imsmd:language>
            </imsmd:general>
        </imsmd:lom>
    </metadata>
    <organizations default="d2l_orgs">
        <organization identifier="d2l_org">
            ${contentItems.join('\n            ')}
        </organization>
    </organizations>
    <resources>
        ${resources}
    </resources>
</manifest>`;

    const orgunitconfig = `<?xml version="1.0" encoding="utf-8"?>\n<orgunit identifier="${orgUnit}" />`;
    return { manifest, orgunitconfig };
  }

  function resourceEntry(identifier, materialType, href) {
    return `<resource identifier="${identifier}" type="webcontent" d2l_2p0:material_type="${materialType}" ` +
      `d2l_2p0:link_target="" href="${href}" title="" />`;
  }

  // --- assembly -------------------------------------------------------------
  // Returns a { filename: rawBody } map. No BOM, no zip — adapters do that.
  function build(cfg) {
    validateConfig(cfg);
    const ids = createIds();
    const files = {};
    const toolResources = [];

    const content = buildContent(cfg, ids, defaultStub);
    Object.assign(files, content.files);

    // Rubrics first, so tools can reference rubric ids.
    const rubrics = buildRubrics(cfg, ids);
    if (rubrics) {
      files['rubrics_d2l.xml'] = rubrics.xml;
      toolResources.push(resourceEntry('res_rubrics', 'd2lrubrics', 'rubrics_d2l.xml'));
    }

    const gradebook = createGradebook(ids);

    const dropboxXml = buildDropboxes(cfg, ids, rubrics, gradebook);
    if (dropboxXml) {
      files['dropbox_d2l.xml'] = dropboxXml;
      toolResources.push(resourceEntry('res_dropbox', 'd2ldropbox', 'dropbox_d2l.xml'));
    }

    const discussions = buildDiscussions(cfg, ids, rubrics, gradebook);
    discussions.forEach((d, i) => {
      files[d.file] = d.xml;
      toolResources.push(resourceEntry(`res_discuss_${i + 1}`, 'd2ldiscussion', d.file));
    });

    const newsXml = buildNews(cfg, ids);
    if (newsXml) {
      files['news_d2l.xml'] = newsXml;
      toolResources.push(resourceEntry('res_news', 'd2lnews', 'news_d2l.xml'));
    }

    // Grades last, after all tools registered their items.
    const gradesXml = gradebook.xml();
    if (gradesXml) {
      files['grades_d2l.xml'] = gradesXml;
      toolResources.push(resourceEntry('res_grades', 'd2lgrades', 'grades_d2l.xml'));
    }

    const { manifest, orgunitconfig } = buildManifest(
      cfg, ids, content.items, content.resources, toolResources
    );
    files['imsmanifest.xml'] = manifest;
    files['orgunitconfig/orgunitconfig.xml'] = orgunitconfig;

    return files;
  }

  return { build, validateConfig, slugify, BOM, DEFAULT_BASENAME };
});

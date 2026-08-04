import {
    appendMediaToMessage,
    chat_metadata,
    eventSource,
    event_types,
    generateQuietPrompt,
    getRequestHeaders,
    saveSettingsDebounced,
} from '../../../script.js';
import {
    extension_settings,
    getApiUrl,
    getContext,
    renderExtensionTemplateAsync,
} from '../../extensions.js';
import { getBase64Async, saveBase64AsFile, delay } from '../../utils.js';
import { getMessageTimeStamp } from '../../RossAscends-mods.js';
import { debounce_timeout, MEDIA_DISPLAY, MEDIA_TYPE, MEDIA_SOURCE, SCROLL_BEHAVIOR } from '../../constants.js';
import { getMultimodalCaption } from '../shared.js';
import { callGenericPopup, Popup, POPUP_TYPE } from '../../popup.js';
import { ActionLoaderHandle, loader } from '../../action-loader.js';
export { MODULE_NAME };

const MODULE_NAME = 'comfyui-video';

const DEFAULT_WORKFLOW = 'Wan22_I2V_Default_Workflow.json';

async function getComfyUrl() {
    const settings = extension_settings[MODULE_NAME] || {};
    if (settings.url) {
        return settings.url;
    }
    const sdSettings = extension_settings.sd || {};
    const url = sdSettings.comfy_url || 'http://192.168.1.202:7801/ComfyBackendDirect';
    return url;
}

async function fetchJson(url, options = {}) {
    const response = await fetch(url, options);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    }
    return response.json();
}

async function loadModelsList() {
    const url = await getComfyUrl();
    if (!url) {
        return { loras: [], vaes: [], textEncoders: [], unets: [] };
    }
    try {
        const [loras, vaes] = await Promise.all([
            fetchJson('/api/comfyui-video/loras', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ url }) }),
            fetchJson('/api/comfyui-video/vaes', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ url }) }),
        ]);
        const unets = await fetchJson('/api/comfyui-video/unets', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ url }) });
        const textEncoders = await fetchJson('/api/comfyui-video/text-encoders', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ url }) });
        return { loras: loras || [], vaes: vaes || [], textEncoders: textEncoders || [], unets: unets || [] };
    } catch (error) {
        console.error('[ComfyUI-Video] Error loading models:', error);
        return { loras: [], vaes: [], textEncoders: [], unets: [] };
    }
}

async function loadComfyWorkflows() {
    try {
        const result = await fetch('/api/comfyui-video/workflows', {
            method: 'POST',
            headers: getRequestHeaders(),
        });
        if (!result.ok) {
            throw new Error('Failed to list workflows.');
        }
        const workflows = await result.json();
        const settings = extension_settings[MODULE_NAME] || {};
        const select = $('#cv_workflow');
        select.empty();
        for (const workflow of workflows) {
            const option = document.createElement('option');
            option.innerText = workflow;
            option.value = workflow;
            option.selected = workflow === (settings.workflow || DEFAULT_WORKFLOW);
            select.append(option);
        }
        settings.workflow = select.val() || DEFAULT_WORKFLOW;
    } catch (error) {
        console.error(`[ComfyUI-Video] Could not load workflows: ${error.message}`);
    }
}

async function onComfyOpenWorkflowEditorClick() {
    const settings = extension_settings[MODULE_NAME] || {};
    let workflow = await (await fetch('/api/comfyui-video/workflow', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            file_name: settings.workflow,
        }),
    })).json();

    const editorHtml = $(await $.get('scripts/extensions/comfyui-video/comfyWorkflowEditor.html'));
    const saveValue = (/** @type {Popup} */ _popup) => {
        workflow = $('#cv_comfy_workflow_editor_workflow').val().toString();
        return true;
    };
    const popup = new Popup(editorHtml, POPUP_TYPE.CONFIRM, '', { okButton: 'Save', cancelButton: 'Cancel', wide: true, large: true, onClosing: saveValue });
    const popupResult = popup.show();

    const checkPlaceholders = () => {
        workflow = $('#cv_comfy_workflow_editor_workflow').val().toString();
        $('.cv_comfy_workflow_editor_placeholder_list > li[data-placeholder]').each(function () {
            const key = this.getAttribute('data-placeholder');
            const found = workflow.search(`%${key}%`) !== -1;
            this.classList[found ? 'remove' : 'add']('cv_comfy_workflow_editor_not_found');
        });
    };

    $('#cv_comfy_workflow_editor_name').text(settings.workflow);
    $('#cv_comfy_workflow_editor_workflow').val(workflow);

    const addPlaceholderDom = (placeholder) => {
        const el = $(`
            <li class="cv_comfy_workflow_editor_not_found" data-placeholder="${placeholder.find}">
                <span class="cv_comfy_workflow_editor_custom_remove" title="Remove custom placeholder">\u2298</span>
                <span class="cv_comfy_workflow_editor_custom_final">"%${placeholder.find}%"</span><br>
                <input placeholder="find" title="find" type="text" class="text_pole cv_comfy_workflow_editor_custom_find" value=""><br>
                <input placeholder="replace" title="replace" type="text" class="text_pole cv_comfy_workflow_editor_custom_replace">
            </li>
        `);
        $('#cv_comfy_workflow_editor_placeholder_list_custom').append(el);
        el.find('.cv_comfy_workflow_editor_custom_find').val(placeholder.find);
        el.find('.cv_comfy_workflow_editor_custom_find').on('input', function () {
            if (!(this instanceof HTMLInputElement)) return;
            placeholder.find = this.value;
            el.find('.cv_comfy_workflow_editor_custom_final').text(`"%${this.value}%"`);
            el.attr('data-placeholder', `${this.value}`);
            checkPlaceholders();
            saveSettingsDebounced();
        });
        el.find('.cv_comfy_workflow_editor_custom_replace').val(placeholder.replace);
        el.find('.cv_comfy_workflow_editor_custom_replace').on('input', function () {
            if (!(this instanceof HTMLInputElement)) return;
            placeholder.replace = this.value;
            saveSettingsDebounced();
        });
        el.find('.cv_comfy_workflow_editor_custom_remove').on('click', () => {
            el.remove();
            const phs = extension_settings[MODULE_NAME].comfyPlaceholders;
            const idx = phs.indexOf(placeholder);
            if (idx !== -1) phs.splice(idx, 1);
            saveSettingsDebounced();
        });
    };

    $('#cv_comfy_workflow_editor_placeholder_add').on('click', () => {
        if (!extension_settings[MODULE_NAME].comfyPlaceholders) {
            extension_settings[MODULE_NAME].comfyPlaceholders = [];
        }
        const placeholder = { find: '', replace: '' };
        extension_settings[MODULE_NAME].comfyPlaceholders.push(placeholder);
        addPlaceholderDom(placeholder);
        saveSettingsDebounced();
    });

    (extension_settings[MODULE_NAME].comfyPlaceholders ?? []).forEach(placeholder => {
        addPlaceholderDom(placeholder);
    });

    checkPlaceholders();
    $('#cv_comfy_workflow_editor_workflow').on('input', checkPlaceholders);

    if (await popupResult) {
        const response = await fetch('/api/comfyui-video/save-workflow', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                file_name: extension_settings[MODULE_NAME].workflow,
                workflow: workflow,
            }),
        });
        if (!response.ok) {
            const text = await response.text();
            toastr.error(`Failed to save workflow.\n\n${text}`);
        }
    }
}

async function onComfyNewWorkflowClick() {
    let name = await callGenericPopup('Workflow name:', POPUP_TYPE.INPUT);
    if (!name) return;
    if (!String(name).toLowerCase().endsWith('.json')) {
        name += '.json';
    }
    extension_settings[MODULE_NAME].workflow = name;
    const response = await fetch('/api/comfyui-video/save-workflow', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            file_name: name,
            workflow: '',
        }),
    });
    if (!response.ok) {
        const text = await response.text();
        toastr.error(`Failed to save workflow.\n\n${text}`);
    }
    saveSettingsDebounced();
    await loadComfyWorkflows();
    await delay(200);
    await onComfyOpenWorkflowEditorClick();
}

async function onComfyDeleteWorkflowClick() {
    const confirm = await callGenericPopup('Delete the workflow? This action is irreversible.', POPUP_TYPE.CONFIRM, '', { okButton: 'Delete', cancelButton: 'Cancel' });
    if (!confirm) return;
    const response = await fetch('/api/comfyui-video/delete-workflow', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            file_name: extension_settings[MODULE_NAME].workflow,
        }),
    });
    if (!response.ok) {
        const text = await response.text();
        toastr.error(`Failed to delete workflow.\n\n${text}`);
    }
    extension_settings[MODULE_NAME].workflow = DEFAULT_WORKFLOW;
    saveSettingsDebounced();
    await loadComfyWorkflows();
}

async function onComfyRenameWorkflowClick() {
    const oldName = extension_settings[MODULE_NAME].workflow;
    if (!oldName) return;

    let newName = await callGenericPopup('Enter new workflow name:', POPUP_TYPE.INPUT, oldName);
    if (!newName) return;

    newName = String(newName).trim();
    if (!newName.toLowerCase().endsWith('.json')) {
        newName += '.json';
    }
    if (newName === oldName) return;

    const existingWorkflow = Array
        .from(document.querySelectorAll('#cv_workflow option'))
        .find(opt => opt instanceof HTMLOptionElement && opt.value === newName);

    if (existingWorkflow) {
        toastr.warning('A workflow with that name already exists');
        return;
    }

    const response = await fetch('/api/comfyui-video/rename-workflow', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            old_name: oldName,
            new_name: newName,
        }),
    });

    if (!response.ok) {
        const text = await response.text();
        toastr.error(`Failed to rename workflow.\n\n${text}`);
        return;
    }

    extension_settings[MODULE_NAME].workflow = newName;
    saveSettingsDebounced();
    await loadComfyWorkflows();
}

function migrateSettings() {
    const s = extension_settings[MODULE_NAME];
    if (!s) {
        extension_settings[MODULE_NAME] = {};
    }
    const sdSettings = extension_settings.sd || {};
    if (!s.url) {
        s.url = sdSettings.comfy_url || 'http://192.168.1.202:7801/ComfyBackendDirect';
        saveSettingsDebounced();
    }
    if (s.workflow === undefined) {
        s.workflow = DEFAULT_WORKFLOW;
    }
    if (s.comfyPlaceholders === undefined) {
        s.comfyPlaceholders = [];
    }
    if (s.unetHigh === undefined) {
        s.unetHigh = '';
    }
    if (s.unetLow === undefined) {
        s.unetLow = '';
    }
    if (s.textEncoder === undefined) {
        s.textEncoder = '';
    }
    if (s.shift === undefined) {
        s.shift = 8.0;
    }
    if (s.fps === undefined) {
        s.fps = 16;
    }
    if (s.duration === undefined) {
        s.duration = 5;
    }
    if (s.steps === undefined) {
        s.steps = 10;
    }
    if (s.splitPoint === undefined) {
        s.splitPoint = 50;
    }
    if (s.guidance === undefined) {
        s.guidance = 6.0;
    }
    if (s.useEndFrame === undefined) {
        s.useEndFrame = false;
    }
    if (s.useSageAttn === undefined) {
        s.useSageAttn = true;
    }
    if (s.sageAttnMode === undefined) {
        s.sageAttnMode = 'auto';
    }
    if (s.seed === undefined) {
        s.seed = -1;
    }
    if (s.samplerHigh === undefined) {
        s.samplerHigh = 'euler_ancestral';
    }
    if (s.samplerLow === undefined) {
        s.samplerLow = 'euler_ancestral';
    }
    if (s.scheduler === undefined) {
        s.scheduler = 'normal';
    }
    if (s.cfgHigh === undefined) {
        s.cfgHigh = 2.0;
    }
    if (s.cfgLow === undefined) {
        s.cfgLow = 1.0;
    }
    if (s.useLora === undefined) {
        s.useLora = false;
    }
    if (s.loraWeight === undefined) {
        s.loraWeight = 0.9;
    }
    if (s.loraHigh === undefined) {
        s.loraHigh = '';
    }
    if (s.loraLow === undefined) {
        s.loraLow = '';
    }
    if (s.unet === undefined) {
        s.unet = s.unetH3 || s.unetHigh || 'minimax_h3_fl2va_pruned_int8_convrot.safetensors';
    }
    if (s.useSplitUnet === undefined) {
        s.useSplitUnet = false;
    }
    if (s.promptPrefix === undefined) {
        s.promptPrefix = '';
    }
    if (s.sendImage === undefined) {
        s.sendImage = true;
    }
    if (s.promptMode === undefined) {
        s.promptMode = 'auto';
    }
    if (s.videoPromptInstruction === undefined) {
        s.videoPromptInstruction = '';
    }
}

/**
 * Computes a MiniMax H3-valid frame length (frames = 1 mod 17 on the model's
 * 17-per-block grid, rounded up) from a requested duration in seconds at 24fps.
 * @param {number} duration Duration in seconds.
 * @param {number} fps Frames per second.
 * @returns {number} Grid-valid frame count.
 */
function getH3VideoLength(duration, fps) {
    const frames = Math.max(5, Math.round(duration * fps));
    return frames + ((5 - (frames % 17) + 17) % 17);
}

/**
 * Removes the LoadImage node and any first/last-frame conditioning from an
 * API-format workflow string, so it runs as pure text-to-video. Nodes of other
 * model types that consumed the removed image are cleaned up as well.
 * @param {string} workflow Serialized API-format workflow.
 * @returns {string} Serialized workflow without image-to-video inputs.
 */
function stripFirstFrame(workflow) {
    const graph = JSON.parse(workflow);
    for (const [id, node] of Object.entries(graph)) {
        if (node.class_type === 'LoadImage') {
            delete graph[id];
        }
    }
    const refsValid = (ref) => Array.isArray(ref) && graph[ref[0]];
    for (const [id, node] of Object.entries(graph)) {
        if (!node.inputs) continue;
        if (node.class_type === 'MiniMaxH3ImageToVideo') {
            delete node.inputs.first_frame;
            delete node.inputs.last_frame;
        }
        for (const key of Object.keys(node.inputs)) {
            if (Array.isArray(node.inputs[key]) && !refsValid(node.inputs[key])) {
                delete node.inputs[key];
            }
        }
    }
    return JSON.stringify(graph);
}

const DEFAULT_VIDEO_PROMPT_INSTRUCTION = `The conversation is producing a short cinematic VIDEO (with NATIVE synchronized audio) to accompany the current scene, which starts from the attached image.

Using the recent conversation (weigh the LAST few messages most heavily), produce ONE video prompt with exactly these sections:
Visual: one line of cinematic style (lighting, lens, palette, texture, mood).
Scene overview: 2-3 sentences. The shot starts on the attached image; describe natural motion out of it. No shot-by-shot storyboard needed.
Motion: 2-4 brief ACTING beats spread across the {duration} second clip (a breath, a glance, a hand tightening, an expression shift) that carry the emotional arc.
Dialogue: If the last messages imply speech, quote each line EXACTLY in double quotes, attribute it to a speaker, and follow it with a parenthetical DELIVERY note stating tone, pace, volume and emotion - for example, She says: "I never wanted this." (quiet, trembling, voice breaking, slow). Derive BOTH the emotion and its INTENSITY from the characters' state in the most recent messages: scale from hushed/restrained for calm or intimate scenes up to urgent, raised or tearful for confrontation or distress. Keep each line short enough for the {duration} second clip, one speaker at a time.
Audio: 2-4 lines of production sound - room tone, ambience, footsteps, music hits - each on its own line with a timestamp. Then restate every spoken line with when it lands (e.g. "her line lands at ~2s") and its delivery so the model paces the emotion.

End with: No text, subtitles, logos or watermarks of any kind.
Plain text, no markdown, about 180 to 220 words.`;

/**
 * Whether the conversation-prompt path should be used for the active workflow.
 * @param {string} promptMode User-selected mode ('auto', 'conversation', 'image').
 * @param {string} workflowFile Active workflow filename.
 * @returns {boolean}
 */
function usesConversationPrompt(promptMode, workflowFile) {
    if (promptMode === 'conversation') {
        return true;
    }
    if (promptMode === 'image') {
        return false;
    }
    return /^MiniMax_H3/i.test(workflowFile || '');
}

/**
 * Generates an omni-modal video prompt from the conversation context, in the
 * spirit of the /sd scene command, emphasizing the most recent messages so the
 * model derives speech and sound for the latest moment.
 * @param {string} instruction Raw instruction template (with {duration}).
 * @param {number} duration Video duration in seconds.
 * @returns {Promise<string>} The generated prompt text.
 */
async function generateVideoPromptFromChat(instruction, duration) {
    const template = (instruction || DEFAULT_VIDEO_PROMPT_INSTRUCTION).replaceAll('{duration}', String(duration));
    const reply = await generateQuietPrompt({ quietPrompt: template });
    if (!reply || typeof reply !== 'string') {
        throw new Error('No video prompt text generated.');
    }
    return reply.trim();
}

async function generateVideo(imageBase64, prompt, negativePrompt, settings, { onProgress, signal } = {}) {
    const url = await getComfyUrl();
    if (!url) throw new Error('ComfyUI URL not configured.');

    const sendImage = settings.sendImage ?? true;
    let filename = null;

    if (sendImage) {
        const uploadResponse = await fetch('/api/comfyui-video/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ url, image: imageBase64 }),
        });
        if (!uploadResponse.ok) {
            throw new Error('Failed to upload image: ' + await uploadResponse.text());
        }
        ({ filename } = await uploadResponse.json());
    }

    const workflowResponse = await fetch('/api/comfyui-video/workflow', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ file_name: settings.workflow || DEFAULT_WORKFLOW }),
    });
    if (!workflowResponse.ok) {
        throw new Error('Failed to load workflow: ' + await workflowResponse.text());
    }
    let workflow = await workflowResponse.json();

    const seed = settings.seed < 0 ? Math.floor(Math.random() * 2147483647) : (settings.seed ?? 0);
    const fps = settings.fps ?? 16;
    const duration = settings.duration ?? 5;
    const length = (duration * fps) + 1;
    const width = settings.width ?? 768;
    const height = settings.height ?? 768;
    const steps = settings.steps ?? 10;
    const splitRatio = (settings.splitPoint ?? 50) / 100;
    const splitStep = Math.max(1, Math.round(steps * splitRatio));
    const guidance = settings.guidance ?? 6.0;
    const shift = settings.shift ?? 8.0;
    const cfgHigh = settings.cfgHigh ?? 2.0;
    const cfgLow = settings.cfgLow ?? 1.0;
    const useSageAttn = settings.useSageAttn ?? true;
    const samplerHigh = settings.samplerHigh ?? 'euler_ancestral';
    const samplerLow = settings.samplerLow ?? 'euler_ancestral';
    const scheduler = settings.scheduler ?? 'normal';
    const useLora = settings.useLora ?? false;
    const loraWeight = settings.loraWeight ?? 0.9;
    const mainUnet = settings.unet || settings.unetH3 || settings.unetHigh || 'minimax_h3_fl2va_pruned_int8_convrot.safetensors';
    const useSplitUnet = settings.useSplitUnet === true;
    const unetHigh = useSplitUnet ? (settings.unetHigh || mainUnet) : mainUnet;
    const unetLow = useSplitUnet ? (settings.unetLow || settings.unetHigh || mainUnet) : mainUnet;
    const textEncoder = settings.textEncoder || 'umt5_xxl_fp8_e4m3fn_scaled.safetensors';
    const vae = settings.vae || 'Wan2_1_VAE_bf16.safetensors';
    const loraHigh = settings.loraHigh || '';
    const loraLow = settings.loraLow || '';

    workflow = workflow.replaceAll('"%image%"', JSON.stringify(filename || ''));
    workflow = workflow.replaceAll('"%prompt%"', JSON.stringify(prompt));
    workflow = workflow.replaceAll('"%negative_prompt%"', JSON.stringify(negativePrompt));
    workflow = workflow.replaceAll('"%text_encoder%"', JSON.stringify(textEncoder));
    workflow = workflow.replaceAll('"%vae%"', JSON.stringify(vae));
    workflow = workflow.replaceAll('"%unet_high%"', JSON.stringify(unetHigh));
    workflow = workflow.replaceAll('"%unet_low%"', JSON.stringify(unetLow));
    workflow = workflow.replaceAll('"%unet%"', JSON.stringify(mainUnet));
    workflow = workflow.replaceAll('"%sampler_high%"', JSON.stringify(samplerHigh));
    workflow = workflow.replaceAll('"%sampler_low%"', JSON.stringify(samplerLow));
    workflow = workflow.replaceAll('"%scheduler%"', JSON.stringify(scheduler));
    let resolvedSageMode = settings.sageAttnMode || 'auto';
    if (settings.useSageAttn === false || resolvedSageMode === 'sdpa') {
        resolvedSageMode = 'disabled';
    }
    workflow = workflow.replaceAll('"%sage_attn_mode%"', JSON.stringify(resolvedSageMode));
    workflow = workflow.replaceAll('"%lora_high%"', JSON.stringify(loraHigh));
    workflow = workflow.replaceAll('"%lora_low%"', JSON.stringify(loraLow));
    workflow = workflow.replaceAll('%seed%', JSON.stringify(seed));
    workflow = workflow.replaceAll('%width%', JSON.stringify(width));
    workflow = workflow.replaceAll('%height%', JSON.stringify(height));
    workflow = workflow.replaceAll('%length%', JSON.stringify(length));
    workflow = workflow.replaceAll('%h3_length%', JSON.stringify(getH3VideoLength(duration, fps)));
    workflow = workflow.replaceAll('%steps%', JSON.stringify(steps));
    workflow = workflow.replaceAll('%split_step%', JSON.stringify(splitStep));
    workflow = workflow.replaceAll('%guidance%', JSON.stringify(guidance));
    workflow = workflow.replaceAll('%shift%', JSON.stringify(shift));
    workflow = workflow.replaceAll('%cfg_high%', JSON.stringify(cfgHigh));
    workflow = workflow.replaceAll('%cfg_low%', JSON.stringify(cfgLow));
    workflow = workflow.replaceAll('%fps%', JSON.stringify(fps));
    workflow = workflow.replaceAll('%lora_weight%', JSON.stringify(loraWeight));

    (settings.comfyPlaceholders ?? []).forEach(ph => {
        workflow = workflow.replaceAll(`"%${ph.find}%"`, JSON.stringify(ph.replace));
        workflow = workflow.replaceAll(`%${ph.find}%`, JSON.stringify(ph.replace));
    });

    if (!sendImage) {
        workflow = stripFirstFrame(workflow);
    }

    console.log('[ComfyUI-Video] Final workflow:', workflow);

    const response = await fetch('/api/comfyui-video/generate', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ url, prompt: JSON.stringify({ prompt: JSON.parse(workflow) }) }),
        signal,
    });

    if (!response.ok) {
        const text = await response.text();
        throw new Error(text || 'Video generation failed.');
    }

    // Read SSE stream: progress events + final done event
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // Parse complete SSE events (separated by \n\n)
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const rawEvent = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);

            let eventType = 'message';
            let dataStr = '';
            for (const line of rawEvent.split('\n')) {
                if (line.startsWith('event:')) {
                    eventType = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                    dataStr += line.slice(5).trim();
                }
            }

            if (!dataStr) continue;
            const data = JSON.parse(dataStr);

            if (eventType === 'progress') {
                if (onProgress) onProgress(data.value ?? 0, data.max ?? 0);
            } else if (eventType === 'done') {
                if (!data.data) throw new Error('No video returned from generation.');
                return data;
            } else if (eventType === 'error') {
                throw new Error(data.message || 'Video generation failed.');
            }
        }
    }

    throw new Error('Connection closed before video finished.');
}

jQuery(async function () {
    migrateSettings();

    async function addSettings() {
        const container = $('#comfyui-video-container');
        if (!container.length) return;
        const html = await renderExtensionTemplateAsync('comfyui-video', 'settings');
        container.append(html);
        await bindSettings();
    }

    async function bindSettings() {
        const settings = extension_settings[MODULE_NAME] || {};

        await loadComfyWorkflows();

        $('#cv_comfy_url').val(settings.url || '').on('input', function () {
            settings.url = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_workflow').on('change', function () {
            settings.workflow = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_open_workflow_editor').on('click', onComfyOpenWorkflowEditorClick);
        $('#cv_new_workflow').on('click', onComfyNewWorkflowClick);
        $('#cv_rename_workflow').on('click', onComfyRenameWorkflowClick);
        $('#cv_delete_workflow').on('click', onComfyDeleteWorkflowClick);

        $('#cv_randomize_seed').on('click', () => {
            $('#cv_seed').val(Math.floor(Math.random() * 2147483647));
        });

        $('#cv_refresh_models').on('click', async () => {
            toastr.info('Refreshing model lists...', 'ComfyUI Video');
            const models = await loadModelsList();
            populateModelDropdowns(models);
            toastr.success('Models refreshed.', 'ComfyUI Video');
        });

        function populateModelDropdowns(models) {
            const unetSelect = $('#cv_unet');
            const unetLowSelect = $('#cv_unet_low');
            const textEncSelect = $('#cv_text_encoder');
            const vaeSelect = $('#cv_vae');
            const loraHighSelect = $('#cv_lora_high');
            const loraLowSelect = $('#cv_lora_low');

            unetSelect.empty();
            unetLowSelect.empty();
            textEncSelect.empty();
            vaeSelect.empty();
            loraHighSelect.empty();
            loraLowSelect.empty();

            const appendModelOptions = (select, list) => {
                if (!Array.isArray(list) || list.length === 0) {
                    return;
                }
                list.forEach(item => {
                    if (typeof item === 'string') {
                        select.append($(`<option value="${item}">${item}</option>`));
                    } else {
                        select.append($(`<option value="${item.value}">${item.text || item.value}</option>`));
                    }
                });
            };

            unetSelect.append($('<option value="">Auto-detect</option>'));
            unetLowSelect.append($('<option value="">Auto-detect</option>'));
            textEncSelect.append($('<option value="">Auto (UMT5 preferred)</option>'));
            vaeSelect.append($('<option value="">Default</option>'));
            loraHighSelect.append($('<option value="">None</option>'));
            loraLowSelect.append($('<option value="">None</option>'));

            appendModelOptions(unetSelect, models.unets);
            appendModelOptions(unetLowSelect, models.unets);

            if (models.textEncoders && models.textEncoders.length > 0) {
                models.textEncoders.forEach(encoderName => {
                    textEncSelect.append($(`<option value="${encoderName}">${encoderName}</option>`));
                });
            }

            if (models.vaes && models.vaes.length > 0) {
                models.vaes.forEach(vaeName => {
                    vaeSelect.append($(`<option value="${vaeName}">${vaeName}</option>`));
                });
            }

            if (models.loras && models.loras.length > 0) {
                models.loras.forEach(loraName => {
                    const option = $(`<option value="${loraName}">${loraName}</option>`);
                    loraHighSelect.append(option);
                    loraLowSelect.append(option.clone());
                });
            }

            unetSelect.val(settings.unet || settings.unetHigh || '');
            unetLowSelect.val(settings.unetLow || '');
            textEncSelect.val(settings.textEncoder || '');
            vaeSelect.val(settings.vae || '');
            loraHighSelect.val(settings.loraHigh || '');
            loraLowSelect.val(settings.loraLow || '');

            unetSelect.on('change', function () {
                settings.unet = $(this).val();
                saveSettingsDebounced();
            });
            unetLowSelect.on('change', function () {
                settings.unetLow = $(this).val();
                saveSettingsDebounced();
            });
            textEncSelect.on('change', function () {
                settings.textEncoder = $(this).val();
                saveSettingsDebounced();
            });
            vaeSelect.on('change', function () {
                settings.vae = $(this).val();
                saveSettingsDebounced();
            });
            loraHighSelect.on('change', function () {
                settings.loraHigh = $(this).val();
                saveSettingsDebounced();
            });
            loraLowSelect.on('change', function () {
                settings.loraLow = $(this).val();
                saveSettingsDebounced();
            });

            const splitControls = [
                '#cv_unet_low',
                '#cv_lora_low',
            ];
            const applySplitState = (split) => {
                splitControls.forEach(sel => $(sel).prop('disabled', !split));
            };

            $('#cv_use_split_unet').prop('checked', settings.useSplitUnet === true).on('change', function () {
                settings.useSplitUnet = $(this).is(':checked');
                applySplitState(settings.useSplitUnet);
                saveSettingsDebounced();
            });
            applySplitState(settings.useSplitUnet === true);
        }

        function setupSliderSync(sliderId, numberId, callback) {
            const slider = document.getElementById(sliderId);
            const number = document.getElementById(numberId);
            if (!slider || !number) return;
            slider.addEventListener('input', function () {
                number.value = this.value;
                if (callback) callback(Number(this.value));
            });
            number.addEventListener('input', function () {
                slider.value = this.value;
                if (callback) callback(Number(this.value));
            });
        }

        setupSliderSync('cv_steps', 'cv_steps_value', (val) => {
            settings.steps = val;
            updateSplitDisplay();
            saveSettingsDebounced();
        });
        setupSliderSync('cv_guidance', 'cv_guidance_value', (val) => {
            settings.guidance = val;
            saveSettingsDebounced();
        });
        setupSliderSync('cv_shift', 'cv_shift_value', (val) => {
            settings.shift = val;
            saveSettingsDebounced();
        });
        setupSliderSync('cv_split_point', 'cv_split_point_value', (val) => {
            settings.splitPoint = val;
            updateSplitDisplay();
            saveSettingsDebounced();
        });
        setupSliderSync('cv_cfg_high', 'cv_cfg_high_value', (val) => {
            settings.cfgHigh = val;
            saveSettingsDebounced();
        });
        setupSliderSync('cv_cfg_low', 'cv_cfg_low_value', (val) => {
            settings.cfgLow = val;
            saveSettingsDebounced();
        });
        setupSliderSync('cv_lora_weight', 'cv_lora_weight_value', (val) => {
            settings.loraWeight = val;
            saveSettingsDebounced();
        });

        function updateSplitDisplay() {
            const pct = settings.splitPoint ?? 50;
            const steps = settings.steps ?? 10;
            const high = Math.max(1, Math.round(steps * pct / 100));
            $('#cv_split_display').text(`${pct}% (${high} high / ${steps - high} low on ${steps} steps)`);
        }

        $('#cv_steps_value').val(settings.steps ?? 10);
        $('#cv_guidance_value').val(settings.guidance ?? 6.0);
        $('#cv_shift_value').val(settings.shift ?? 8.0);
        $('#cv_split_point_value').val(settings.splitPoint ?? 50);
        $('#cv_cfg_high_value').val(settings.cfgHigh ?? 2.0);
        $('#cv_cfg_low_value').val(settings.cfgLow ?? 1.0);
        $('#cv_lora_weight_value').val(settings.loraWeight ?? 0.9);
        updateSplitDisplay();

        $('#cv_seed').val(settings.seed ?? -1).on('input', function () {
            settings.seed = Number($(this).val());
            saveSettingsDebounced();
        });

        $('#cv_randomize_seed').on('click', () => {
            const newSeed = Math.floor(Math.random() * 2147483647);
            $('#cv_seed').val(newSeed);
            settings.seed = newSeed;
            saveSettingsDebounced();
        });

        $('#cv_send_image').prop('checked', settings.sendImage !== false).on('change', function () {
            settings.sendImage = $(this).is(':checked');
            saveSettingsDebounced();
        });

        $('#cv_use_sageattn').prop('checked', settings.useSageAttn !== false).on('change', function () {
            settings.useSageAttn = $(this).is(':checked');
            saveSettingsDebounced();
        });

        $('#cv_use_lora').prop('checked', settings.useLora === true).on('change', function () {
            settings.useLora = $(this).is(':checked');
            saveSettingsDebounced();
        });

        $('#cv_sage_attn_mode').val(settings.sageAttnMode || 'auto').on('change', function () {
            settings.sageAttnMode = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_sampler_high').val(settings.samplerHigh || 'euler_ancestral').on('change', function () {
            settings.samplerHigh = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_sampler_low').val(settings.samplerLow || 'euler_ancestral').on('change', function () {
            settings.samplerLow = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_scheduler').val(settings.scheduler || 'normal').on('change', function () {
            settings.scheduler = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_resolution').val(settings.resolution || '768,768').on('change', function () {
            const [w, h] = $(this).val().split(',').map(Number);
            settings.resolution = $(this).val();
            settings.width = w;
            settings.height = h;
            saveSettingsDebounced();
        });

        $('#cv_fps').val(settings.fps ?? 16).on('change', function () {
            settings.fps = Number($(this).val());
            saveSettingsDebounced();
        });

        $('#cv_duration').val(settings.duration ?? 5).on('change', function () {
            settings.duration = Number($(this).val());
            saveSettingsDebounced();
        });

        $('#cv_negative_prompt').val(settings.negativePrompt || '').on('input', function () {
            settings.negativePrompt = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_prompt_prefix').val(settings.promptPrefix || '').on('input', function () {
            settings.promptPrefix = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_prompt_mode').val(settings.promptMode || 'auto').on('change', function () {
            settings.promptMode = $(this).val();
            saveSettingsDebounced();
        });

        $('#cv_video_prompt_instruction').val(settings.videoPromptInstruction || '').on('input', function () {
            settings.videoPromptInstruction = $(this).val();
            saveSettingsDebounced();
        });

        const models = await loadModelsList();
        populateModelDropdowns(models);
    }

    $(document).on('click', '.mes_img_vid', async function () {
        const messageBlock = $(this).closest('.mes');
        const mediaContainer = $(this).closest('.mes_media_container');
        const messageMedia = mediaContainer.find('.mes_img, .mes_video');
        if (messageMedia.hasClass('generating')) return;
        messageMedia.addClass('generating');

        try {
            const messageId = Number(messageBlock.attr('mesid'));
            const mediaIndex = Number(mediaContainer.attr('data-index'));
            const data = getContext().chat[messageId];
            if (!data?.extra?.media?.[mediaIndex]) throw new Error('No image found at this position.');

            const media = data.extra.media[mediaIndex];
            const imageResponse = await fetch(media.url);
            const imageBlob = await imageResponse.blob();
            const imageBase64 = await getBase64Async(imageBlob);
            const settings = extension_settings[MODULE_NAME] || {};

            let prompt = '';
            let negativePrompt = '';

            const useConversation = usesConversationPrompt(settings.promptMode, settings.workflow || DEFAULT_WORKFLOW);
            if (useConversation) {
                try {
                    prompt = await generateVideoPromptFromChat(settings.videoPromptInstruction, settings.duration ?? 5);
                } catch (e) {
                    console.warn('[ComfyUI-Video] Conversation prompt failed, falling back to image prompt:', e);
                }
            }

            if (!prompt) {
                if (media.source === MEDIA_SOURCE.GENERATED) {
                    prompt = media.title || data.extra?.title || '';
                    negativePrompt = media.negative || data.extra?.negative || '';
                } else {
                    try {
                        prompt = await getMultimodalCaption(imageBase64, 'Describe this image concisely for video generation prompt:');
                    } catch (e) {
                        console.warn('[ComfyUI-Video] Caption failed, using default:', e);
                    }
                }
            }

            const promptPrefix = (settings.promptPrefix || '').trim();
            const finalPrompt = (promptPrefix ? promptPrefix + '\n' : '') + (settings.prompt || prompt || 'high quality, smooth motion, cinematic');
            const finalNegative = (settings.negativePrompt || negativePrompt || 'blurry, distorted, low quality, artifacts').trim();

            const abortController = new AbortController();
            let loaderHandle = ActionLoaderHandle.EMPTY;

            try {
                loaderHandle = loader.show({
                    blocking: false,
                    slug: 'comfyui-video-generation',
                    title: 'Video Generation',
                    message: 'Generating video...',
                    progress: true,
                    onStop: () => abortController.abort('Aborted by user'),
                });

                const result = await generateVideo(imageBase64, finalPrompt, finalNegative, settings, {
                    onProgress: (value, max) => loaderHandle.setProgress(value, max),
                    signal: abortController.signal,
                });

                const videoFilename = `comfyui_video_${Date.now()}`;
                const videoPath = await saveBase64AsFile(result.data, videoFilename, videoFilename, result.format);
                const videoAttachment = {
                    url: videoPath,
                    type: MEDIA_TYPE.VIDEO,
                    source: MEDIA_SOURCE.GENERATED,
                    title: finalPrompt || 'ComfyUI video',
                    negative: finalNegative || '',
                };
                if (!Array.isArray(data.extra.media)) {
                    data.extra.media = [];
                }
                data.extra.media.push(videoAttachment);
                data.extra.media_index = data.extra.media.length - 1;
                data.extra.inline_image = false;
                appendMediaToMessage(data, messageBlock, SCROLL_BEHAVIOR.KEEP);
                try {
                    await getContext().saveChat();
                } catch (saveError) {
                    console.warn('Failed to save chat:', saveError);
                }
            } catch (genErr) {
                if (abortController.signal.aborted) {
                    console.log('[ComfyUI-Video] Generation stopped by user');
                    toastr.info('Video generation stopped.', 'Video Generation');
                } else {
                    throw genErr;
                }
            } finally {
                await loaderHandle.hide();
            }
        } catch (e) {
            console.error('Video generation failed', e);
            toastr.error(e.message || 'Unknown error', 'Video Generation Failed');
        } finally {
            messageMedia.removeClass('generating');
        }
    });

    await addSettings();
});

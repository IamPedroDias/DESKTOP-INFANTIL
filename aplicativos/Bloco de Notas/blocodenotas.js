import { Editor, Extension } from "@tiptap/core";
import { DOMParser as ProseMirrorDOMParser, DOMSerializer } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyleKit } from "@tiptap/extension-text-style";
import Image from "@tiptap/extension-image";

const STORAGE_KEY = "desktop-infantil:notepad-content:v1";

const editorContentElement = document.querySelector(".editor-content");
const toolbar = document.querySelector(".toolbar");
const fontSelector = document.querySelector("#font-family");
const sizeSelector = document.querySelector("#font-size");
const paragraphStyleSelector = document.querySelector("#paragraph-style");
const fontColorInput = document.querySelector("#font-color");
const applyCustomColorBtn = document.querySelector("#apply-custom-color");
const openColorPickerBtn = document.querySelector("#open-color-picker");
const customColorSwatch = document.querySelector("#custom-color-swatch");
const newSheetModal = document.querySelector("#new-sheet-modal");
const modalCancelBtn = document.querySelector("#modal-cancel-btn");
const modalConfirmBtn = document.querySelector("#modal-confirm-btn");

const PAGES_STORAGE_KEY = "desktop-infantil:notepad-pages:v1";
const EMPTY_PAGE = "<p></p>";
const previousPageButton = document.querySelector("#previous-page");
const nextPageButton = document.querySelector("#next-page");
const pageIndicator = document.querySelector("#page-indicator");
const addPageButton = document.querySelector("#add-page");
const removePageButton = document.querySelector("#remove-page");
const PAGE_BOTTOM_SAFETY_PX = 4;

function updateCustomSwatch(color) {
    if (customColorSwatch) {
        customColorSwatch.style.setProperty("--swatch-color", color);
    }
}

function measurePageOverflow(view, doc, safetyMargin = PAGE_BOTTOM_SAFETY_PX) {
    const page = document.createElement("div");
    page.className = "text-editor";
    page.setAttribute("aria-hidden", "true");
    page.style.cssText = "position: fixed; left: -10000px; top: 0; visibility: hidden; pointer-events: none;";

    const content = document.createElement("div");
    content.className = view.dom.className;
    content.removeAttribute("contenteditable");
    content.append(DOMSerializer.fromSchema(view.state.schema).serializeFragment(doc.content));
    page.append(content);
    document.body.append(page);

    const fullPageHeight = page.getBoundingClientRect().height;
    page.style.height = `${fullPageHeight - safetyMargin}px`;
    const overflow = Math.max(0, content.scrollHeight - content.clientHeight);
    page.remove();
    return overflow;
}

function updatePageOverflowState(element, view) {
    const hasActualOverflow = measurePageOverflow(view, view.state.doc, 0) > 0;
    element.classList.toggle("has-overflow", hasActualOverflow);
}

function parsePlainTextSlice(view, text) {
    const wrapper = document.createElement("div");
    for (const line of text.split("\n")) {
        const paragraph = document.createElement("p");
        paragraph.textContent = line;
        wrapper.append(paragraph);
    }

    return ProseMirrorDOMParser.fromSchema(view.state.schema).parseSlice(wrapper, {
        preserveWhitespace: "full"
    });
}

const PageLimit = Extension.create({
    name: "pageLimit",

    addProseMirrorPlugins() {
        return [new Plugin({
            filterTransaction: (transaction, state) => {
                if (!transaction.docChanged) return true;

                const view = this.editor.view;
                const currentOverflow = measurePageOverflow(view, state.doc);
                const nextOverflow = measurePageOverflow(view, transaction.doc);

                // Existing overfull pages remain editable so the user can remove content.
                // New edits may keep or reduce overflow, but cannot make it worse.
                return nextOverflow <= currentOverflow || nextOverflow === 0;
            }
        })];
    }
});

function handlePagePaste(view, event, slice) {
    const fullPaste = view.state.tr.replaceSelection(slice);
    if (measurePageOverflow(view, fullPaste.doc) === 0) return false;

    const clipboardText = event.clipboardData?.getData("text/plain")
        || slice.content.textBetween(0, slice.content.size, "\n");
    const characters = Array.from(clipboardText.replace(/\r\n?/g, "\n"));
    let low = 0;
    let high = characters.length;

    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const partialSlice = parsePlainTextSlice(view, characters.slice(0, middle).join(""));
        const candidate = view.state.tr.replaceSelection(partialSlice);

        if (measurePageOverflow(view, candidate.doc) === 0) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }

    if (low > 0) {
        const partialSlice = parsePlainTextSlice(view, characters.slice(0, low).join(""));
        view.dispatch(view.state.tr.replaceSelection(partialSlice).scrollIntoView());
    }

    // A paste that exceeds the page is inserted as plain text up to the available space.
    return true;
}

const ParagraphStyle = Extension.create({
    name: "paragraphStyle",

    addGlobalAttributes() {
        return [{
            types: ["paragraph"],
            attributes: {
                documentStyle: {
                    default: null,
                    parseHTML: element => element.getAttribute("data-document-style"),
                    renderHTML: attributes => (
                        attributes.documentStyle
                            ? { "data-document-style": attributes.documentStyle }
                            : {}
                    )
                }
            }
        }];
    },

    addCommands() {
        return {
            setDocumentStyle: style => ({ commands }) => (
                commands.updateAttributes("paragraph", { documentStyle: style })
            )
        };
    }
});

function loadPages() {
    try {
        const saved = JSON.parse(localStorage.getItem(PAGES_STORAGE_KEY));

        if (Array.isArray(saved?.pages) && saved.pages.length > 0) {
            const index = Number.isInteger(saved.activeIndex) ? saved.activeIndex : 0;

            return {
                pages: saved.pages,
                activeIndex: Math.max(0, Math.min(index, saved.pages.length - 1))
            };
        }
    } catch {
        // Tenta recuperar o documento salvo no formato anterior.
    }

    try {
        const previousContent = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return { pages: [previousContent ?? EMPTY_PAGE], activeIndex: 0 };
    } catch {
        return { pages: [EMPTY_PAGE], activeIndex: 0 };
    }
}

const { pages: savedContents, activeIndex: initialPageIndex } = loadPages();
const pages = savedContents.map(content => ({ content }));
const mountedPages = new Map();

let activePageIndex = initialPageIndex;
let editor;

function savePages() {
    try {
        localStorage.setItem(PAGES_STORAGE_KEY, JSON.stringify({
            pages: pages.map(page => page.content),
            activeIndex: activePageIndex
        }));
    } catch {
        // As folhas continuam editáveis durante a sessão.
    }
}

function mountPage(page) {
    const element = document.createElement("div");
    element.className = "text-editor";
    editorContentElement.append(element);

    const pageEditor = new Editor({
        element,
        extensions: [
            StarterKit,
            TextStyleKit,
            TextAlign.configure({
                types: ["heading", "paragraph"],
                alignments: ["left", "center", "right", "justify"]
            }),
            ParagraphStyle,
            PageLimit,
            Image.configure({
                HTMLAttributes: {
                    class: "tiptap-image"
                }
            })
        ],
        content: page.content,
        editorProps: {
            attributes: {
                class: "tiptap-content",
                role: "textbox",
                "aria-multiline": "true",
                spellcheck: "true"
            },
            handlePaste: handlePagePaste
        },
        onSelectionUpdate: ({ editor: currentEditor }) => {
            if (currentEditor === editor) updateToolbarState(currentEditor);
        },
        onUpdate: ({ editor: currentEditor }) => {
            page.content = currentEditor.getJSON();
            updatePageOverflowState(element, currentEditor.view);
            savePages();
            if (currentEditor === editor) updateToolbarState(currentEditor);
        }
    });

    updatePageOverflowState(element, pageEditor.view);

    const mountedPage = { element, editor: pageEditor };
    mountedPages.set(page, mountedPage);
    return mountedPage;
}

function showPage(index, focus = false) {
    if (index < 0 || index >= pages.length) return;

    const previousPage = mountedPages.get(pages[activePageIndex]);
    if (previousPage) previousPage.element.hidden = true;

    const currentPage = pages[index];
    const page = mountedPages.get(currentPage) ?? mountPage(currentPage);
    activePageIndex = index;
    editor = page.editor;
    page.element.hidden = false;
    editor.view.dom.setAttribute("aria-label", `Área de edição da folha ${index + 1}`);

    previousPageButton.disabled = index === 0;
    nextPageButton.disabled = index === pages.length - 1;
    removePageButton.disabled = pages.length === 1;
    pageIndicator.textContent = (activePageIndex + 1) + "/" + pages.length;

    updateToolbarState(editor);
    savePages();

    if (focus) editor.commands.focus();
}

previousPageButton.addEventListener("click", () => showPage(activePageIndex - 1, true));
nextPageButton.addEventListener("click", () => showPage(activePageIndex + 1, true));

addPageButton.addEventListener("click", () => {
    pages.push({ content: EMPTY_PAGE });
    showPage(pages.length - 1, true);
});

showPage(initialPageIndex);

function runCommand(command) {
    const actions = {
        bold: () => editor.chain().focus().toggleBold().run(),
        italic: () => editor.chain().focus().toggleItalic().run(),
        underline: () => editor.chain().focus().toggleUnderline().run(),
        strikeThrough: () => editor.chain().focus().toggleStrike().run(),
        justifyLeft: () => editor.chain().focus().setTextAlign("left").run(),
        justifyCenter: () => editor.chain().focus().setTextAlign("center").run(),
        justifyRight: () => editor.chain().focus().setTextAlign("right").run(),
        justifyFull: () => editor.chain().focus().setTextAlign("justify").run(),
        undo: () => editor.chain().focus().undo().run(),
        redo: () => editor.chain().focus().redo().run()
    };

    actions[command]?.();
}

function applyParagraphStyle(style) {
    const chain = editor.chain().focus();

    // Limpa atributos manuais conflitantes de tamanho de fonte e negrito ao trocar de estilo
    chain.unsetMark("textStyle").unsetMark("bold");

    if (style === "p") {
        chain.unsetMark("italic").unsetMark("underline").unsetMark("strike").setParagraph().setDocumentStyle(null).run();
        return;
    }

    if (style === "h1" || style === "h2") {
        chain.setDocumentStyle(null).setHeading({ level: Number(style.slice(1)) }).run();
        return;
    }

    chain.setParagraph().setDocumentStyle(style).run();
}

function updateToolbarState(currentEditor) {
    const isH1 = currentEditor.isActive("heading", { level: 1 });
    const isH2 = currentEditor.isActive("heading", { level: 2 });
    const docStyle = currentEditor.getAttributes("paragraph").documentStyle;
    const isFigureStyle = docStyle === "figure-title" || docStyle === "figure-caption";

    const commandStates = {
        bold: currentEditor.isActive("bold") || isH1,
        italic: currentEditor.isActive("italic"),
        underline: currentEditor.isActive("underline"),
        strikeThrough: currentEditor.isActive("strike"),
        justifyLeft: currentEditor.isActive({ textAlign: "left" }),
        justifyCenter: currentEditor.isActive({ textAlign: "center" }),
        justifyRight: currentEditor.isActive({ textAlign: "right" }),
        justifyFull: currentEditor.isActive({ textAlign: "justify" })
    };

    toolbar.querySelectorAll("[data-command]").forEach(button => {
        const command = button.dataset.command;
        const isActive = commandStates[command] ?? false;

        button.classList.toggle("active", isActive);

        if (command === "undo") {
            button.disabled = !currentEditor.can().undo();
        } else if (command === "redo") {
            button.disabled = !currentEditor.can().redo();
        } else {
            button.setAttribute("aria-pressed", String(isActive));
        }
    });

    const { fontFamily, fontSize, color } = currentEditor.getAttributes("textStyle");

    fontSelector.value = (
        fontFamily && [...fontSelector.options].some(option => option.value === fontFamily)
    ) ? fontFamily : "Arial";

    const sizeInPoints = fontSize?.replace("pt", "");
    if (sizeInPoints) {
        sizeSelector.value = [...sizeSelector.options].some(option => option.value === sizeInPoints) ? sizeInPoints : "12";
    } else {
        sizeSelector.value = isFigureStyle ? "10" : "12";
    }

    if (/^#[0-9a-f]{6}$/i.test(color || "")) {
        fontColorInput.value = color;
        updateCustomSwatch(color);
    }

    if (isH1) {
        paragraphStyleSelector.value = "h1";
    } else if (isH2) {
        paragraphStyleSelector.value = "h2";
    } else {
        paragraphStyleSelector.value = docStyle || "p";
    }
}

editorContentElement?.addEventListener("click", () => {
    if (editor && !editor.isFocused) {
        editor.commands.focus();
    }
});

toolbar.addEventListener("mousedown", event => {
    if (event.target.closest("button")) {
        event.preventDefault();
    }
});

toolbar.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;

    if (button.dataset.command) {
        runCommand(button.dataset.command);
    }

    if (button.dataset.color) {
        const color = button.dataset.color;
        fontColorInput.value = color;
        updateCustomSwatch(color);
        editor.chain().focus().setColor(color).run();
    }
});

applyCustomColorBtn.addEventListener("click", () => {
    const color = fontColorInput.value;
    updateCustomSwatch(color);
    editor.chain().focus().setColor(color).run();
});

openColorPickerBtn.addEventListener("click", () => {
    fontColorInput.click();
});

fontSelector.addEventListener("change", event => {
    editor.chain().focus().setFontFamily(event.target.value).run();
});

sizeSelector.addEventListener("change", event => {
    editor.chain().focus().setFontSize(`${event.target.value}pt`).run();
});

paragraphStyleSelector.addEventListener("change", event => {
    applyParagraphStyle(event.target.value);
});

const insertImageBtn = document.querySelector("#insert-image-btn");
const imageFileInput = document.querySelector("#image-file-input");

insertImageBtn?.addEventListener("click", () => {
    imageFileInput?.click();
});

imageFileInput?.addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
        alert("Por favor, selecione um arquivo de imagem válido.");
        return;
    }

    if (file.size > 5 * 1024 * 1024) {
        alert("A imagem deve ter no máximo 5MB.");
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        editor.chain().focus().setImage({ src: e.target.result }).run();
    };
    reader.readAsDataURL(file);
    event.target.value = "";
});

const newSheetBtn = document.querySelector("#new-sheet-btn");

function resetEditor() {
    editor.chain().clearContent().setParagraph().focus().run();
}

const modalTitle = document.querySelector("#modal-title");
const modalMessage = document.querySelector("#modal-message");
let pendingPageAction;

function removeCurrentPage() {
    if (pages.length <= 1) return;

    const [removedPage] = pages.splice(activePageIndex, 1);
    const mountedPage = mountedPages.get(removedPage);
    mountedPage.editor.destroy();
    mountedPage.element.remove();
    mountedPages.delete(removedPage);

    showPage(Math.min(activePageIndex, pages.length - 1), true);
}

function openPageModal(title, message, action) {
    pendingPageAction = action;
    modalTitle.textContent = title;
    modalMessage.textContent = message;
    modalConfirmBtn.textContent = `Sim, ${title.toLowerCase()}`;
    newSheetModal.hidden = false;
    modalCancelBtn.focus();
}

function closeNewSheetModal() {
    newSheetModal.hidden = true;
    pendingPageAction = undefined;
    editor.commands.focus();
}

newSheetBtn.addEventListener("click", () => {
    if (editor.isEmpty) {
        resetEditor();
        return;
    }
    openPageModal("Limpar folha", "Quer apagar o conteúdo da folha atual?", resetEditor);
});

removePageButton.addEventListener("click", () => {
    openPageModal(
        "Remover folha",
        `Quer remover a folha ${activePageIndex + 1} e todo o seu conteúdo?`,
        removeCurrentPage
    );
});

modalCancelBtn.addEventListener("click", closeNewSheetModal);
modalConfirmBtn.addEventListener("click", () => {
    const action = pendingPageAction;
    pendingPageAction = undefined;
    newSheetModal.hidden = true;
    action?.();
});

// Close modal on overlay click
newSheetModal.addEventListener("click", (event) => {
    if (event.target === newSheetModal) {
        closeNewSheetModal();
    }
});

// Close modal on Escape key
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !newSheetModal.hidden) {
        closeNewSheetModal();
    }
});


// Declare chrome variable to fix undeclared variable error
const chrome = window.chrome

class ReplitContentScript {
  constructor() {
    this.setupMessageHandlers()
    this.detectProject()
    this.setupObservers()
    this.projectCache = new Map()
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === "getProjectInfo") {
        const projectInfo = this.getProjectInfo()
        sendResponse(projectInfo)
      } else if (request.action === "extractProjectData") {
        this.extractProjectData().then(sendResponse)
        return true // Keep message channel open for async response
      } else if (request.action === "getFileTree") {
        this.getFileTree().then(sendResponse)
        return true
      }
    })
  }

  setupObservers() {
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
          // Check if file tree or editor content changed
          this.detectProject()
        }
      })
    })

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    })
  }

  detectProject() {
    // Check if we're on a Replit project page
    if (this.isProjectPage()) {
      console.log("[ReplPush] Project page detected")
      const projectInfo = this.getProjectInfo()
      if (projectInfo) {
        this.projectCache.set("current", projectInfo)
      }
    }
  }

  isProjectPage() {
    const url = window.location.href
    const pathname = window.location.pathname

    // Check various Replit URL patterns
    const patterns = [
      /replit\.com\/@[\w-]+\/[\w-]+/, // @username/project-name
      /replit\.com\/~[\w-]+/, // ~project-name (legacy)
      /replit\.com\/repls\/[\w-]+/, // /repls/project-id
    ]

    const matchesPattern = patterns.some((pattern) => pattern.test(url))

    // Also check for presence of Replit editor elements
    const hasEditor = document.querySelector('.monaco-editor, .CodeMirror, [class*="editor"]')
    const hasFileTree = document.querySelector('[class*="file"], [data-testid*="file"]')

    return matchesPattern && (hasEditor || hasFileTree)
  }

  getProjectInfo() {
    if (!this.isProjectPage()) {
      return null
    }

    let projectName = "unknown-project"
    let username = "unknown-user"

    // Try to extract from URL
    const urlParts = window.location.pathname.split("/")
    if (urlParts.length >= 3 && urlParts[1].startsWith("@")) {
      username = urlParts[1].substring(1) // Remove @
      projectName = urlParts[2]
    } else if (urlParts.length >= 2 && urlParts[1].startsWith("~")) {
      projectName = urlParts[1].substring(1) // Remove ~
    }

    // Try to extract from page title or header elements
    const titleSelectors = ['h1[class*="title"]', '[data-testid="project-title"]', ".project-name", "title"]

    for (const selector of titleSelectors) {
      const element = document.querySelector(selector)
      if (element && element.textContent.trim()) {
        const text = element.textContent.trim()
        if (text !== "Replit" && !text.includes("Loading")) {
          projectName = text.split(" - ")[0] // Remove " - Replit" suffix
          break
        }
      }
    }

    const language = this.detectProjectLanguage()

    return {
      projectName: projectName,
      username: username,
      url: window.location.href,
      language: language,
      timestamp: Date.now(),
    }
  }

  detectProjectLanguage() {
    const languageIndicators = [
      { selector: '[class*="python"], [data-language="python"]', language: "python" },
      { selector: '[class*="javascript"], [data-language="javascript"]', language: "javascript" },
      { selector: '[class*="typescript"], [data-language="typescript"]', language: "typescript" },
      { selector: '[class*="java"], [data-language="java"]', language: "java" },
      { selector: '[class*="cpp"], [data-language="cpp"]', language: "cpp" },
      { selector: '[class*="html"], [data-language="html"]', language: "html" },
      { selector: '[class*="css"], [data-language="css"]', language: "css" },
    ]

    for (const indicator of languageIndicators) {
      if (document.querySelector(indicator.selector)) {
        return indicator.language
      }
    }

    // Fallback: check file extensions in visible tabs
    const tabs = document.querySelectorAll('[class*="tab"], [data-testid*="tab"]')
    for (const tab of tabs) {
      const text = tab.textContent || ""
      const match = text.match(/\.(\w+)$/)
      if (match) {
        const ext = match[1].toLowerCase()
        const langMap = {
          py: "python",
          js: "javascript",
          ts: "typescript",
          java: "java",
          cpp: "cpp",
          c: "c",
          html: "html",
          css: "css",
          go: "go",
          rs: "rust",
          rb: "ruby",
        }
        if (langMap[ext]) {
          return langMap[ext]
        }
      }
    }

    return "unknown"
  }

  async extractProjectData() {
    try {
      if (!this.isProjectPage()) {
        return { success: false, error: "Not on a project page" }
      }

      console.log("[v0] Starting project data extraction...")
      const projectInfo = this.getProjectInfo()
      const files = await this.extractFiles()

      console.log("[v0] Extracted", files.length, "files from project")

      return {
        success: true,
        projectData: {
          name: projectInfo.projectName,
          username: projectInfo.username,
          url: projectInfo.url,
          language: projectInfo.language,
          files: files,
          extractedAt: new Date().toISOString(),
        },
      }
    } catch (error) {
      console.error("[v0] Project extraction error:", error)
      return { success: false, error: error.message }
    }
  }

  async extractFiles() {
    const files = []

    console.log("[v0] Looking for file tree...")
    const fileTree = await this.getFileTree()

    if (fileTree.length > 0) {
      console.log("[v0] Found file tree with", fileTree.length, "files")
      // Extract files from file tree
      for (const fileInfo of fileTree) {
        const file = await this.extractFileContent(fileInfo)
        if (file) {
          files.push(file)
        }
      }
    } else {
      console.log("[v0] No file tree found, extracting current file...")
      // Fallback: try to get current file content
      const currentFile = this.getCurrentFileContent()
      if (currentFile) {
        files.push(currentFile)
      }
    }

    return files
  }

  async getFileTree() {
    const fileTreeSelectors = [
      // Modern Replit selectors
      '[data-testid="file-tree"] [data-testid="file-item"]',
      '[data-testid="filetree"] [data-testid="file"]',

      // Legacy selectors
      ".file-tree .file-item",
      ".workspace-file-tree .file",
      '[class*="file-tree"] [class*="file-item"]',

      // Generic file selectors
      '[class*="file"][class*="name"]',
      '[role="treeitem"]',
      ".tree-item[data-file]",
    ]

    let fileElements = []

    for (const selector of fileTreeSelectors) {
      fileElements = document.querySelectorAll(selector)
      if (fileElements.length > 0) {
        console.log("[v0] Found files using selector:", selector)
        break
      }
    }

    const fileTree = []

    for (const element of fileElements) {
      const fileName = this.extractFileNameFromElement(element)
      const isDirectory = this.isDirectoryElement(element)

      if (fileName && !isDirectory) {
        fileTree.push({
          name: fileName,
          path: fileName,
          element: element,
          type: this.getFileType(fileName),
        })
      }
    }

    return fileTree
  }

  extractFileNameFromElement(element) {
    const nameSelectors = ['[data-testid="file-name"]', ".file-name", ".name", '[class*="name"]']

    for (const selector of nameSelectors) {
      const nameElement = element.querySelector(selector)
      if (nameElement) {
        return nameElement.textContent.trim()
      }
    }

    // Fallback to element text content
    const text = element.textContent.trim()
    // Filter out common UI text that's not a filename
    if (text && !text.includes("New file") && !text.includes("Upload") && text.length < 100) {
      return text
    }

    return null
  }

  isDirectoryElement(element) {
    const directoryIndicators = [
      '[class*="folder"]',
      '[class*="directory"]',
      '[data-type="folder"]',
      '[data-type="directory"]',
    ]

    return directoryIndicators.some((selector) => element.matches(selector) || element.querySelector(selector))
  }

  async extractFileContent(fileInfo) {
    try {
      if (fileInfo.element) {
        fileInfo.element.click()

        // Wait for content to load
        await this.waitForContentLoad()

        const content = this.getCurrentFileContent()
        if (content && content.content) {
          return {
            path: fileInfo.path,
            content: content.content,
            type: fileInfo.type,
            size: content.content.length,
          }
        }
      }

      return null
    } catch (error) {
      console.error("[v0] Error extracting file content for", fileInfo.name, ":", error)
      return {
        path: fileInfo.path,
        content: `// Could not extract content for ${fileInfo.name}`,
        type: fileInfo.type,
        size: 0,
        error: error.message,
      }
    }
  }

  async waitForContentLoad(timeout = 2000) {
    return new Promise((resolve) => {
      const startTime = Date.now()

      const checkContent = () => {
        const hasContent =
          document.querySelector(".monaco-editor, .CodeMirror") || document.querySelector('textarea[class*="editor"]')

        if (hasContent || Date.now() - startTime > timeout) {
          resolve()
        } else {
          setTimeout(checkContent, 100)
        }
      }

      checkContent()
    })
  }

  getCurrentFileContent() {
    const debug = []
    let extractedCode = ""
    let method = ""

    // Method 1: Monaco Editor (most reliable)
    try {
      if (window.monaco && window.monaco.editor) {
        const models = window.monaco.editor.getModels()
        debug.push("monaco models:" + models.length)
        for (const model of models) {
          const val = model.getValue()
          if (val && val.length > extractedCode.length) {
            extractedCode = val
            method = "Monaco"
          }
        }
      }
    } catch (e) {
      debug.push("monaco error:" + e.message)
    }

    // Method 2: Textareas (fallback)
    if (!extractedCode) {
      const textareas = Array.from(document.querySelectorAll("textarea"))
      debug.push("textareas:" + textareas.length)
      textareas.forEach((textarea, idx) => {
        const val = textarea.value || ""
        if (val.length > extractedCode.length) {
          extractedCode = val
          method = "Textarea #" + idx
        }
      })
    }

    // Method 3: CodeMirror instances
    if (!extractedCode && window.CodeMirror) {
      try {
        const cmElements = Array.from(document.querySelectorAll(".CodeMirror"))
        debug.push("codemirror elements:" + cmElements.length)
        cmElements.forEach((el, idx) => {
          if (el.CodeMirror && el.CodeMirror.getValue) {
            const val = el.CodeMirror.getValue()
            if (val.length > extractedCode.length) {
              extractedCode = val
              method = "CodeMirror #" + idx
            }
          }
        })
      } catch (e) {
        debug.push("cm error:" + e.message)
      }
    }

    // Method 4: DOM text content (last resort)
    if (!extractedCode) {
      const candidates = Array.from(
        document.querySelectorAll('[class*="editor"], [id*="editor"], pre code, .view-line'),
      )
      debug.push("editor-like elements:" + candidates.length)
      candidates.forEach((el, idx) => {
        const txt = el.textContent || ""
        if (txt.trim().length > extractedCode.length) {
          extractedCode = txt.trim()
          method = "DOM text #" + idx
        }
      })
    }

    if (extractedCode && extractedCode.trim()) {
      const fileName = this.getCurrentFileName() || "main.py"
      console.log("[v0] Code extracted using method:", method, "Debug:", debug)
      return {
        path: fileName,
        content: extractedCode,
        type: this.getFileType(fileName),
        method: method,
        debug: debug,
      }
    }

    console.log("[v0] No code extracted. Debug:", debug)
    return null
  }

  getCurrentFileName() {
    const selectors = [
      // Modern Replit selectors
      '[data-testid="active-tab"] [data-testid="tab-name"]',
      '[data-testid="active-tab"] .tab-name',

      // Legacy selectors
      ".tab.active .tab-name",
      ".file-tab.active .file-name",
      ".workspace-tab.active .tab-title",

      // Generic active tab selectors
      '[class*="tab"][class*="active"] [class*="name"]',
      '[aria-selected="true"] [class*="name"]',
    ]

    for (const selector of selectors) {
      const element = document.querySelector(selector)
      if (element && element.textContent.trim()) {
        return element.textContent.trim()
      }
    }

    // Fallback: look for any visible file name
    const fallbackSelectors = [".tab-name", ".file-name", '[class*="filename"]']

    for (const selector of fallbackSelectors) {
      const element = document.querySelector(selector)
      if (element && element.textContent.trim()) {
        const text = element.textContent.trim()
        if (text.includes(".")) {
          // Likely a filename with extension
          return text
        }
      }
    }

    return null
  }

  getFileType(fileName) {
    const extension = fileName.split(".").pop()?.toLowerCase()
    const typeMap = {
      // Programming languages
      py: "python",
      js: "javascript",
      ts: "typescript",
      jsx: "javascript",
      tsx: "typescript",
      java: "java",
      cpp: "cpp",
      cxx: "cpp",
      cc: "cpp",
      c: "c",
      h: "c",
      hpp: "cpp",
      go: "go",
      rs: "rust",
      rb: "ruby",
      php: "php",
      swift: "swift",
      kt: "kotlin",
      scala: "scala",
      cs: "csharp",

      // Web technologies
      html: "html",
      htm: "html",
      css: "css",
      scss: "scss",
      sass: "sass",
      less: "less",

      // Data formats
      json: "json",
      xml: "xml",
      yaml: "yaml",
      yml: "yaml",
      toml: "toml",

      // Documentation
      md: "markdown",
      markdown: "markdown",
      txt: "text",
      readme: "markdown",

      // Configuration
      env: "text",
      gitignore: "text",
      dockerfile: "dockerfile",
      makefile: "makefile",
    }

    return typeMap[extension] || "text"
  }

  detectLanguage(code) {
    const clean = (code || "").toLowerCase()
    if (/class\s+\w+\s*:/i.test(code) || /def\s+\w+\s*\(/.test(code)) return "python"
    if (/public\s+class/.test(code)) return "java"
    if (/function\s+\w+\s*\(/.test(code) || /const\s+\w+\s*=/.test(code)) return "javascript"
    if (/#include\s*</.test(code)) return "cpp"
    if (/<html|<div|<span/.test(code)) return "html"
    if (/\.[\w-]+\s*\{/.test(code)) return "css"
    return "python" // default fallback
  }
}

// Initialize content script when DOM is ready
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => new ReplitContentScript())
} else {
  new ReplitContentScript()
}

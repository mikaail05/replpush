// Advanced sync management for Replit to GitHub synchronization
class SyncManager {
  constructor(chrome) {
    this.chrome = chrome
    this.syncQueue = []
    this.syncHistory = []
    this.isProcessing = false
    this.maxRetries = 3
    this.retryDelay = 1000 // 1 second
  }

  async addToQueue(projectData, options = {}) {
    const syncJob = {
      id: this.generateJobId(),
      projectData,
      options: {
        force: options.force || false,
        createBranch: options.createBranch || false,
        branchName: options.branchName || null,
        commitMessage: options.commitMessage || null,
        ...options,
      },
      status: "queued",
      createdAt: Date.now(),
      retries: 0,
    }

    this.syncQueue.push(syncJob)

    if (!this.isProcessing) {
      this.processQueue()
    }

    return syncJob.id
  }

  async processQueue() {
    if (this.isProcessing || this.syncQueue.length === 0) {
      return
    }

    this.isProcessing = true

    while (this.syncQueue.length > 0) {
      const job = this.syncQueue.shift()
      await this.processJob(job)
    }

    this.isProcessing = false
  }

  async processJob(job) {
    try {
      job.status = "processing"
      job.startedAt = Date.now()

      console.log("[v0] Processing sync job:", job.id)

      const result = await this.syncProjectToGitHub(job.projectData, job.options)

      if (result.success) {
        job.status = "completed"
        job.result = result
        console.log("[v0] Sync job completed successfully:", job.id)
      } else {
        throw new Error(result.error || "Sync failed")
      }
    } catch (error) {
      console.error("[v0] Sync job failed:", job.id, error)

      if (job.retries < this.maxRetries) {
        job.retries++
        job.status = "retrying"

        // Add delay before retry
        await this.sleep(this.retryDelay * job.retries)

        // Add back to queue for retry
        this.syncQueue.unshift(job)
        console.log("[v0] Retrying sync job:", job.id, "Attempt:", job.retries)
      } else {
        job.status = "failed"
        job.error = error.message
        console.error("[v0] Sync job failed permanently:", job.id)
      }
    } finally {
      job.completedAt = Date.now()
      this.syncHistory.push(job)

      // Keep only last 50 sync jobs in history
      if (this.syncHistory.length > 50) {
        this.syncHistory = this.syncHistory.slice(-50)
      }
    }
  }

  async syncProjectToGitHub(projectData, options = {}) {
    try {
      const { github_token, github_user, settings } = await this.chrome.storage.local.get([
        "github_token",
        "github_user",
        "settings",
      ])

      if (!github_token || !github_user) {
        return { success: false, error: "Not authenticated with GitHub" }
      }

      const repoName = options.repoName || settings?.repoName || "replit-projects"
      const isPrivate = options.isPrivate ?? settings?.syncPrivate ?? false

      // Ensure repository exists
      const repo = await this.ensureRepository(github_token, github_user.login, repoName, isPrivate)

      // Create branch if requested
      let targetBranch = "main"
      if (options.createBranch && options.branchName) {
        await this.createBranch(github_token, github_user.login, repoName, options.branchName)
        targetBranch = options.branchName
      }

      // Generate README if it doesn't exist
      await this.ensureReadme(github_token, github_user.login, repoName, projectData, targetBranch)

      // Upload project files
      const uploadResults = await this.uploadProjectFiles(
        github_token,
        github_user.login,
        repoName,
        projectData,
        targetBranch,
        options,
      )

      // Update sync statistics
      await this.updateSyncStats(projectData.name, uploadResults)

      return {
        success: true,
        repoUrl: `https://github.com/${github_user.login}/${repoName}`,
        projectUrl: `https://github.com/${github_user.login}/${repoName}/tree/${targetBranch}/${projectData.name}`,
        branch: targetBranch,
        filesUploaded: uploadResults.filter((r) => r.status === "success").length,
        filesFailed: uploadResults.filter((r) => r.status === "failed").length,
        results: uploadResults,
      }
    } catch (error) {
      console.error("[v0] Sync error:", error)
      return { success: false, error: error.message }
    }
  }

  async ensureRepository(token, username, repoName, isPrivate) {
    const repoUrl = `https://api.github.com/repos/${username}/${repoName}`

    try {
      const response = await fetch(repoUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "ReplPush-Extension/1.0",
        },
      })

      if (response.ok) {
        return await response.json()
      }
    } catch (error) {
      console.log("[v0] Repository check failed, will create new one")
    }

    // Create repository
    const createResponse = await fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "User-Agent": "ReplPush-Extension/1.0",
      },
      body: JSON.stringify({
        name: repoName,
        description: "Automatically synced Replit projects via ReplPush",
        private: isPrivate,
        auto_init: true,
        gitignore_template: "Node",
        license_template: "mit",
      }),
    })

    if (!createResponse.ok) {
      const error = await createResponse.json()
      throw new Error(`Failed to create repository: ${error.message || createResponse.statusText}`)
    }

    return await createResponse.json()
  }

  async createBranch(token, username, repoName, branchName) {
    try {
      // Get main branch SHA
      const mainResponse = await fetch(`https://api.github.com/repos/${username}/${repoName}/git/refs/heads/main`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "ReplPush-Extension/1.0",
        },
      })

      if (!mainResponse.ok) {
        throw new Error("Failed to get main branch reference")
      }

      const mainData = await mainResponse.json()
      const mainSha = mainData.object.sha

      // Create new branch
      const createBranchResponse = await fetch(`https://api.github.com/repos/${username}/${repoName}/git/refs`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "Content-Type": "application/json",
          "User-Agent": "ReplPush-Extension/1.0",
        },
        body: JSON.stringify({
          ref: `refs/heads/${branchName}`,
          sha: mainSha,
        }),
      })

      if (!createBranchResponse.ok && createBranchResponse.status !== 422) {
        // 422 means branch already exists, which is fine
        throw new Error("Failed to create branch")
      }

      return true
    } catch (error) {
      console.error("[v0] Branch creation error:", error)
      return false
    }
  }

  async ensureReadme(token, username, repoName, projectData, branch = "main") {
    const readmePath = `${projectData.name}/README.md`

    try {
      // Check if README already exists
      const existingResponse = await fetch(
        `https://api.github.com/repos/${username}/${repoName}/contents/${readmePath}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github.v3+json",
            "User-Agent": "ReplPush-Extension/1.0",
          },
        },
      )

      if (existingResponse.ok) {
        return // README already exists
      }
    } catch (error) {
      // README doesn't exist, we'll create it
    }

    // Generate README content
    const readmeContent = this.generateReadmeContent(projectData)
    const encodedContent = btoa(unescape(encodeURIComponent(readmeContent)))

    // Create README
    await fetch(`https://api.github.com/repos/${username}/${repoName}/contents/${readmePath}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "User-Agent": "ReplPush-Extension/1.0",
      },
      body: JSON.stringify({
        message: `Add README for ${projectData.name}`,
        content: encodedContent,
        branch: branch,
      }),
    })
  }

  generateReadmeContent(projectData) {
    const date = new Date().toLocaleDateString()
    const fileList = projectData.files.map((f) => `- ${f.path}`).join("\n")

    return `# ${projectData.name}

**Language:** ${projectData.language || "Unknown"}  
**Synced from:** [Replit](${projectData.url})  
**Last updated:** ${date}

## Files

${fileList}

## Description

This project was automatically synced from Replit using ReplPush.

---

*Generated by [ReplPush](https://github.com/your-username/replpush)*
`
  }

  async uploadProjectFiles(token, username, repoName, projectData, branch = "main", options = {}) {
    const results = []
    const batchSize = 5 // Process files in batches to avoid rate limiting

    for (let i = 0; i < projectData.files.length; i += batchSize) {
      const batch = projectData.files.slice(i, i + batchSize)
      const batchPromises = batch.map((file) =>
        this.uploadSingleFile(token, username, repoName, projectData, file, branch, options),
      )

      const batchResults = await Promise.allSettled(batchPromises)

      batchResults.forEach((result, index) => {
        if (result.status === "fulfilled") {
          results.push(result.value)
        } else {
          results.push({
            file: batch[index].path,
            status: "failed",
            error: result.reason.message,
          })
        }
      })

      // Small delay between batches to respect rate limits
      if (i + batchSize < projectData.files.length) {
        await this.sleep(200)
      }
    }

    return results
  }

  async uploadSingleFile(token, username, repoName, projectData, file, branch, options) {
    try {
      const filePath = `${projectData.name}/${file.path}`

      // Check if file already exists
      let sha = null
      let shouldUpdate = options.force || false

      try {
        const existingResponse = await fetch(
          `https://api.github.com/repos/${username}/${repoName}/contents/${filePath}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/vnd.github.v3+json",
              "User-Agent": "ReplPush-Extension/1.0",
            },
          },
        )

        if (existingResponse.ok) {
          const existingData = await existingResponse.json()
          sha = existingData.sha

          // Check if content has changed
          const existingContent = atob(existingData.content.replace(/\s/g, ""))
          const newContent = file.content
          shouldUpdate = options.force || existingContent !== newContent
        } else {
          shouldUpdate = true // File doesn't exist, so we should create it
        }
      } catch (error) {
        shouldUpdate = true // Assume we should create the file
      }

      if (!shouldUpdate) {
        return {
          file: filePath,
          status: "skipped",
          reason: "No changes detected",
        }
      }

      const content = btoa(unescape(encodeURIComponent(file.content)))

      const commitMessage =
        options.commitMessage || `${sha ? "Update" : "Add"} ${file.path} from Replit project ${projectData.name}`

      const requestBody = {
        message: commitMessage,
        content: content,
        branch: branch,
      }

      if (sha) {
        requestBody.sha = sha
      }

      const response = await fetch(`https://api.github.com/repos/${username}/${repoName}/contents/${filePath}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "Content-Type": "application/json",
          "User-Agent": "ReplPush-Extension/1.0",
        },
        body: JSON.stringify(requestBody),
      })

      if (response.ok) {
        const responseData = await response.json()
        return {
          file: filePath,
          status: "success",
          sha: responseData.content.sha,
          url: responseData.content.html_url,
        }
      } else {
        const errorData = await response.json()
        throw new Error(errorData.message || response.statusText)
      }
    } catch (error) {
      return {
        file: file.path,
        status: "failed",
        error: error.message,
      }
    }
  }

  async updateSyncStats(projectName, results) {
    try {
      const { syncStats = {} } = await this.chrome.storage.local.get(["syncStats"])

      const stats = syncStats[projectName] || {
        totalSyncs: 0,
        successfulSyncs: 0,
        failedSyncs: 0,
        lastSync: null,
        filesUploaded: 0,
      }

      stats.totalSyncs++
      stats.lastSync = Date.now()

      const successful = results.filter((r) => r.status === "success").length
      const failed = results.filter((r) => r.status === "failed").length

      if (failed === 0) {
        stats.successfulSyncs++
      } else {
        stats.failedSyncs++
      }

      stats.filesUploaded += successful

      syncStats[projectName] = stats

      await this.chrome.storage.local.set({ syncStats })
    } catch (error) {
      console.error("[v0] Failed to update sync stats:", error)
    }
  }

  generateJobId() {
    return `sync_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  getSyncHistory() {
    return this.syncHistory.slice() // Return copy
  }

  getQueueStatus() {
    return {
      queueLength: this.syncQueue.length,
      isProcessing: this.isProcessing,
      queue: this.syncQueue.map((job) => ({
        id: job.id,
        projectName: job.projectData.name,
        status: job.status,
        createdAt: job.createdAt,
        retries: job.retries,
      })),
    }
  }
}

// Export for use in background script
if (typeof module !== "undefined" && module.exports) {
  module.exports = SyncManager
} else if (typeof window !== "undefined") {
  window.SyncManager = SyncManager
}

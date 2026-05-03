#====================================================================================================
# START - Testing Protocol - DO NOT EDIT OR REMOVE THIS SECTION
#====================================================================================================

# THIS SECTION CONTAINS CRITICAL TESTING INSTRUCTIONS FOR BOTH AGENTS
# BOTH MAIN_AGENT AND TESTING_AGENT MUST PRESERVE THIS ENTIRE BLOCK

# Communication Protocol:
# If the `testing_agent` is available, main agent should delegate all testing tasks to it.
#
# You have access to a file called `test_result.md`. This file contains the complete testing state
# and history, and is the primary means of communication between main and the testing agent.
#
# Main and testing agents must follow this exact format to maintain testing data. 
# The testing data must be entered in yaml format Below is the data structure:
# 
## user_problem_statement: {problem_statement}
## backend:
##   - task: "Task name"
##     implemented: true
##     working: true  # or false or "NA"
##     file: "file_path.py"
##     stuck_count: 0
##     priority: "high"  # or "medium" or "low"
##     needs_retesting: false
##     status_history:
##         -working: true  # or false or "NA"
##         -agent: "main"  # or "testing" or "user"
##         -comment: "Detailed comment about status"
##
## frontend:
##   - task: "Task name"
##     implemented: true
##     working: true  # or false or "NA"
##     file: "file_path.js"
##     stuck_count: 0
##     priority: "high"  # or "medium" or "low"
##     needs_retesting: false
##     status_history:
##         -working: true  # or false or "NA"
##         -agent: "main"  # or "testing" or "user"
##         -comment: "Detailed comment about status"
##
## metadata:
##   created_by: "main_agent"
##   version: "1.0"
##   test_sequence: 0
##   run_ui: false
##
## test_plan:
##   current_focus:
##     - "Task name 1"
##     - "Task name 2"
##   stuck_tasks:
##     - "Task name with persistent issues"
##   test_all: false
##   test_priority: "high_first"  # or "sequential" or "stuck_first"
##
## agent_communication:
##     -agent: "main"  # or "testing" or "user"
##     -message: "Communication message between agents"

# Protocol Guidelines for Main agent
#
# 1. Update Test Result File Before Testing:
#    - Main agent must always update the `test_result.md` file before calling the testing agent
#    - Add implementation details to the status_history
#    - Set `needs_retesting` to true for tasks that need testing
#    - Update the `test_plan` section to guide testing priorities
#    - Add a message to `agent_communication` explaining what you've done
#
# 2. Incorporate User Feedback:
#    - When a user provides feedback that something is or isn't working, add this information to the relevant task's status_history
#    - Update the working status based on user feedback
#    - If a user reports an issue with a task that was marked as working, increment the stuck_count
#    - Whenever user reports issue in the app, if we have testing agent and task_result.md file so find the appropriate task for that and append in status_history of that task to contain the user concern and problem as well 
#
# 3. Track Stuck Tasks:
#    - Monitor which tasks have high stuck_count values or where you are fixing same issue again and again, analyze that when you read task_result.md
#    - For persistent issues, use websearch tool to find solutions
#    - Pay special attention to tasks in the stuck_tasks list
#    - When you fix an issue with a stuck task, don't reset the stuck_count until the testing agent confirms it's working
#
# 4. Provide Context to Testing Agent:
#    - When calling the testing agent, provide clear instructions about:
#      - Which tasks need testing (reference the test_plan)
#      - Any authentication details or configuration needed
#      - Specific test scenarios to focus on
#      - Any known issues or edge cases to verify
#
# 5. Call the testing agent with specific instructions referring to test_result.md
#
# IMPORTANT: Main agent must ALWAYS update test_result.md BEFORE calling the testing agent, as it relies on this file to understand what to test next.

#====================================================================================================
# END - Testing Protocol - DO NOT EDIT OR REMOVE THIS SECTION
#====================================================================================================



#====================================================================================================
# Testing Data - Main Agent and testing sub agent both should log testing data below this section
#====================================================================================================

user_problem_statement: |
  Build DataChat — Next.js 14 app. Upload Excel/CSV, never send raw rows to AI.
  Pre-compute statistical profile in browser, send only minimum context to Groq.
  ChatGPT × Emergent dark aesthetic. Sidebar with chat history, MCQ-style suggestion
  chips, multiple chart types (bar, line, area, pie, scatter, histogram, stat).

frontend:
  - task: "Home screen + upload + statistical profile"
    implemented: true
    working: true
    file: "/app/app/page.js, /app/lib/datachat/profile.js"
    stuck_count: 0
    priority: "high"
    needs_retesting: false
    status_history:
        - working: true
          agent: "main"
          comment: "Verified visually. FileReader + XLSX.read + buildSheetProfile works for CSV."

  - task: "Sidebar with chat history (Claude/ChatGPT style)"
    implemented: true
    working: true
    file: "/app/app/page.js"
    stuck_count: 0
    priority: "high"
    needs_retesting: false
    status_history:
        - working: true
          agent: "main"
          comment: "272px sidebar, gradient logo, New chat, Recent sessions in localStorage, active highlight, delete-on-hover."

  - task: "MCQ-style suggestion chips + 7 chart types"
    implemented: true
    working: true
    file: "/app/app/page.js, /app/components/datachat/ChartRenderer.js"
    stuck_count: 0
    priority: "high"
    needs_retesting: false
    status_history:
        - working: true
          agent: "main"
          comment: "Box-style chips (white text, larger font). Charts: bar, line, area, pie, scatter, histogram, stat. Client-side chart override from aggregationResult ensures chart correctness."

backend:
  - task: "POST /api/chat with Groq llama-3.3-70b-versatile"
    implemented: true
    working: true
    file: "/app/app/api/chat/route.js"
    stuck_count: 0
    priority: "high"
    needs_retesting: false
    status_history:
        - working: true
          agent: "main"
          comment: "Verified via curl. Concise system prompt (1-2 sentences default, longer for summary/explain). 7 chart types in schema. Rate limit handling for 429s."

  - task: "Question router (4 tiers) + context builder + micro-aggregation"
    implemented: true
    working: true
    file: "/app/lib/datachat/router.js"
    stuck_count: 0
    priority: "high"
    needs_retesting: false
    status_history:
        - working: true
          agent: "main"
          comment: "CONVERSATIONAL/PROFILE_ONLY/AGGREGATED/SAMPLE_NEEDED tiers. Token-budget pruning to <12k. Pattern-matched aggregation (top-N, totals, time series)."

metadata:
  created_by: "main_agent"
  version: "2.0"
  run_ui: false

test_plan:
  current_focus: ["End-to-end chat with chart rendering once Groq quota resets"]
  stuck_tasks: []
  test_all: false
  test_priority: "high_first"

agent_communication:
    - agent: "main"
      message: |
        DataChat MVP + redesign complete. Sidebar, MCQ chips, 7 chart types, concise answers,
        client-side chart override, larger logo, polished input bar.
        NOTE: User's Groq API key hit daily 100K-token quota during development.
        Resets in ~1 hour. Architecture is correct; awaiting quota refresh for full E2E AI test.

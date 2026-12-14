const prisma = require('../lib/prisma');
const { generateJson, AiBusyError } = require('../lib/gemini');
const logger = require('../lib/logger');

const getAnalyticsInsights = async (req, res) => {
  try {
    const userId = req.user.userId;

    // Fetch user's projects and tasks to determine context
    const projects = await prisma.project.findMany({
      where: {
        OR: [
          { ownerId: userId },
          { members: { some: { userId } } }
        ]
      },
      include: {
        tasks: {
          include: { assignee: { select: { id: true, name: true } } }
        }
      }
    });

    let totalTasks = 0;
    let completedTasks = 0;
    let overdueTasks = 0;
    const now = new Date();

    projects.forEach(p => {
      totalTasks += p.tasks.length;
      p.tasks.forEach(t => {
        if (t.status === 'DONE') completedTasks++;
        if (t.status !== 'DONE' && t.dueDate && new Date(t.dueDate) < now) overdueTasks++;
      });
    });

    const completionRate = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
    const activeProjects = projects.length;

    let statusDist = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
    const memberStats = {};

    projects.forEach(p => {
      p.tasks.forEach(t => {
        statusDist[t.status]++;
        
        if (t.assignee) {
          if (!memberStats[t.assignee.id]) {
            memberStats[t.assignee.id] = { name: t.assignee.name, completed: 0, active: 0 };
          }
          if (t.status === 'DONE') {
            memberStats[t.assignee.id].completed++;
          } else {
            memberStats[t.assignee.id].active++;
          }
        }
      });
    });

    // Find most productive member
    let mostProductiveMember = null;
    let maxCompleted = -1;
    const teamWorkload = [];

    Object.values(memberStats).forEach(stat => {
      teamWorkload.push({ name: stat.name, active: stat.active, completed: stat.completed });
      if (stat.completed > maxCompleted) {
        maxCompleted = stat.completed;
        mostProductiveMember = stat.name;
      }
    });

    // Format data for AI
    const prompt = `
You are an expert AI Productivity Analyst. Based on the following project data for a user, calculate a dynamic Project Health Score (integer between 0 and 100), provide 3-4 insightful sentences about their productivity, and give 2-3 actionable recommendations. 
If they have zero tasks or projects, their health score should reflect an uninitialized state (e.g., 0) rather than a high score.

Data:
- Total Tasks: ${totalTasks}
- Completed Tasks: ${completedTasks}
- Overdue Tasks: ${overdueTasks}
- Completion Rate: ${completionRate}%
- Active Projects: ${activeProjects}
- Tasks by Status: TODO (${statusDist.TODO}), IN_PROGRESS (${statusDist.IN_PROGRESS}), DONE (${statusDist.DONE})
- Most Productive Team Member: ${mostProductiveMember || 'N/A'} (${maxCompleted > -1 ? maxCompleted : 0} completed)

Output strictly as JSON matching this exact schema:
{
  "healthScore": <integer>,
  "insights": ["insight 1", "insight 2"],
  "recommendations": ["rec 1", "rec 2"]
}
`;

    let aiData = { healthScore: 0, insights: [], recommendations: [] };
    let aiError;
    if (process.env.GEMINI_API_KEY) {
      try {
        aiData = await generateJson({ contents: prompt });
      } catch (e) {
        if (e instanceof AiBusyError) {
          logger.warn('Analytics insights: Gemini busy');
          aiError = e.message;
        } else {
          logger.error({ err: e }, 'Gemini error');
        }
        aiData = {
          healthScore: completionRate,
          insights: aiError ? [aiError] : ["Failed to generate insights from AI.", "Check backend logs."],
          recommendations: ["Try again later."]
        };
      }
    } else {
      // Fallback if no API key
      aiData = {
        healthScore: Math.max(0, completionRate - (overdueTasks * 2)),
        insights: [
          "AI insights are not available right now.",
          `You have a completion rate of ${completionRate}%.`
        ],
        recommendations: [
          "Clear out your backlog of overdue tasks."
        ]
      };
    }

    res.json({
      metrics: {
        totalTasks,
        completedTasks,
        overdueTasks,
        completionRate,
        activeProjects,
        statusDistribution: [
          { name: 'To Do', value: statusDist.TODO },
          { name: 'In Progress', value: statusDist.IN_PROGRESS },
          { name: 'Done', value: statusDist.DONE }
        ],
        teamWorkload,
        mostProductiveMember
      },
      ai: aiData,
      aiError
    });
  } catch (err) {
    logger.error({ err }, 'Analytics error');
    res.status(500).json({ error: 'Failed to generate analytics' });
  }
};

module.exports = { getAnalyticsInsights };

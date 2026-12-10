import { useEffect, useState } from 'react'
import state from './state'

export const useDownloadTasks = () => {
  const [tasks, setTasks] = useState(state.tasks)

  useEffect(() => {
    global.state_event.on('downloadTasksUpdated', setTasks)
    return () => {
      global.state_event.off('downloadTasksUpdated', setTasks)
    }
  }, [])

  return tasks
}

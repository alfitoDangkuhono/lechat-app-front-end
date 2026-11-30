import { FiPhone, FiVideo } from 'react-icons/fi'
import './GroupCallBanner.css'

function describeParticipants(participants) {
  const names = participants.map((participant) => participant.name).filter(Boolean)
  if (!names.length) return `${participants.length} peserta`
  if (names.length <= 2) return names.join(' dan ')
  return `${names.slice(0, 2).join(', ')} dan ${names.length - 2} lainnya`
}

// Banner di jendela chat grup saat ada panggilan grup berlangsung yang belum kita ikuti.
function GroupCallBanner({ groupCall, onJoin }) {
  if (!groupCall) return null
  const isVideo = groupCall.media === 'video'

  return (
    <div className="group-call-banner" role="status">
      <span className="group-call-banner-icon" aria-hidden="true">
        {isVideo ? <FiVideo /> : <FiPhone />}
      </span>
      <span className="group-call-banner-copy">
        <strong>Panggilan {isVideo ? 'video' : 'suara'} grup sedang berlangsung</strong>
        <span>{describeParticipants(groupCall.participants)}</span>
      </span>
      <button type="button" className="group-call-banner-join" onClick={onJoin}>
        Gabung
      </button>
    </div>
  )
}

export default GroupCallBanner

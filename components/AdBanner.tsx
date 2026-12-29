import React, { useState, useEffect, useCallback } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { Sponsor } from '../src/types';

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const getSafeExternalUrl = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '#';
};

const getSafeImageUrl = (rawUrl?: string): string => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) {
    return SAFE_DATA_IMAGE_REGEX.test(trimmed) ? trimmed : '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '';
};

interface AdBannerProps {
  onClose?: () => void;
}

const AdBanner: React.FC<AdBannerProps> = ({ onClose }) => {
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [currentAdIndex, setCurrentAdIndex] = useState(0);
  const [isVisible, setIsVisible] = useState(true);

  const fetchSponsors = useCallback(async () => {
    try {
      const res = await fetch('/api/sponsors', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !Array.isArray(data.sponsors)) return;
      const activeOnly = data.sponsors.filter((s: Sponsor) => s && s.id && s.active !== false);
      setSponsors(activeOnly);
      setCurrentAdIndex((prev) => (activeOnly.length === 0 ? 0 : prev % activeOnly.length));
      if (activeOnly.length > 0) {
        setIsVisible(true);
      }
    } catch {
      // Mantém estado atual caso momentaneamente offline
    }
  }, []);

  useEffect(() => {
    fetchSponsors();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchSponsors();
      }
    };
    const handleFocus = () => {
      fetchSponsors();
    };
    const handleSponsorsUpdated = () => {
      fetchSponsors();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('agendei:sponsors-updated', handleSponsorsUpdated);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('agendei:sponsors-updated', handleSponsorsUpdated);
    };
  }, [fetchSponsors]);

  useEffect(() => {
    if (sponsors.length <= 1) return;
    const interval = setInterval(() => {
      setCurrentAdIndex((prev) => (prev + 1) % sponsors.length);
    }, 10000);

    return () => clearInterval(interval);
  }, [sponsors.length]);

  if (!isVisible || sponsors.length === 0) return null;

  const safeIndex = currentAdIndex % sponsors.length;
  const ad = sponsors[safeIndex];
  const safeHref = getSafeExternalUrl(ad.link);
  const safeImage = getSafeImageUrl(ad.imageUrl);

  const handleClose = () => {
    setIsVisible(false);
    if (onClose) onClose();
  };

  return (
    <section className="animate-in fade-in slide-in-from-top-4 duration-700">
      <div className={`w-full ${ad.color || 'bg-gradient-to-r from-[#002776] to-[#009B3A]'} ${ad.textColor || 'text-white'} p-4 min-h-[75px] rounded-2xl shadow-sm relative overflow-hidden animate-in fade-in duration-500 flex flex-col justify-center`}>
        <button onClick={handleClose} className="absolute top-2 right-2 p-1.5 hover:bg-black/10 rounded-full transition-colors z-10" aria-label="Fechar patrocinador">
          <X size={16} />
        </button>

        <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
          <div className="flex items-center gap-3 flex-1 min-w-[160px]">
            {safeImage && (
              <img
                src={safeImage}
                alt={ad.title}
                className="w-12 h-12 rounded-xl object-cover bg-white/15 border border-white/20 shrink-0"
              />
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[9px] font-black uppercase tracking-widest opacity-60 bg-black/10 px-1.5 py-0.5 rounded-md shrink-0">Patrocinado</span>
                <h4 className="font-black text-[14px] uppercase tracking-wide truncate">{ad.title}</h4>
              </div>
              <p className="text-[11.5px] opacity-90 line-clamp-2">{ad.description}</p>
            </div>
          </div>

          <div className="shrink-0">
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 text-[11.5px] font-black uppercase tracking-widest bg-white/20 hover:bg-white/30 px-3 py-2 rounded-lg transition-colors"
            >
              {ad.cta} <ExternalLink size={14} />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
};

export default AdBanner;

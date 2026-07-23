import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Minus } from 'lucide-react';

const faqData = [
  {
    id: 1,
    category: 'General',
    question: 'What makes TaskFlow different from other tools?',
    answer: 'TaskFlow is built specifically for performance and deep work. We stripped away the clutter, optimized page load speeds, and designed a keyboard-driven interface so you can track your work without getting slowed down by the tool itself.'
  },
  {
    id: 2,
    category: 'Pricing',
    question: 'Is there a free plan available?',
    answer: 'Yes! Our Basic plan is 100% free forever for personal use. It includes up to 3 projects, standard task boards, a 7-day activity history, and access to our community forum.'
  },
  {
    id: 3,
    category: 'Security',
    question: 'How is my data secured?',
    answer: 'We use enterprise-grade encryption (TLS) for all data in transit and at rest. Your information is backed up daily in secure, compliant data centers, ensuring your intellectual property remains private and protected.'
  },
  {
    id: 4,
    category: 'Technical',
    question: 'How does real-time collaboration work?',
    answer: 'Our client applications are powered by a real-time database. The moment a team member updates a task status, adds a comment, or changes a priority, the UI updates instantly for everyone else viewing the project.'
  },
  {
    id: 5,
    category: 'Integration',
    question: 'Can I integrate with my existing tools?',
    answer: 'Absolutely. Pro users get access to webhook integrations that allow you to connect TaskFlow to Slack, GitHub, Jira, and hundreds of other services via Zapier or custom endpoints.'
  },
  {
    id: 6,
    category: 'General',
    question: 'How do LLM Summaries work?',
    answer: 'Our AI engine securely processes your recently completed task titles and descriptions using an LLM to generate plain-text weekly summaries. This helps you quickly report on project status without manually compiling notes.'
  },
  {
    id: 7,
    category: 'Pricing',
    question: 'Can I switch plans later?',
    answer: 'Yes, you can upgrade from Basic to Pro at any time, or downgrade if you no longer need the advanced features. We prorate your billing automatically based on when you make the switch.'
  },
  {
    id: 8,
    category: 'Technical',
    question: 'Do you offer an API?',
    answer: 'Yes! We provide a comprehensive REST API for our Pro and Enterprise customers, allowing you to programmatically manage tasks, projects, and users to build custom workflows.'
  }
];

const categories = ['All', 'General', 'Technical', 'Pricing', 'Security', 'Integration'];

export default function FAQSection() {
  const [activeCategory, setActiveCategory] = useState('All');
  const [expandedId, setExpandedId] = useState(null);

  const filteredFaqs = faqData.filter(
    faq => activeCategory === 'All' || faq.category === activeCategory
  );

  return (
    <section className="py-24 md:py-32 bg-[#FFFFFF]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto mb-12">
          <motion.h2 
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            className="text-4xl md:text-[56px] font-semibold tracking-tight leading-tight mb-6"
          >
            Frequently Asked Questions
          </motion.h2>
          <motion.p 
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: 0.1 }}
            className="text-[19px] text-[#6E6E73]"
          >
            Everything you need to know about the product and billing.
          </motion.p>
        </div>

        {/* Categories */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ delay: 0.2 }}
          className="flex flex-wrap justify-center gap-2 mb-16"
        >
          {categories.map((category) => (
            <button
              key={category}
              onClick={() => {
                setActiveCategory(category);
                setExpandedId(null);
              }}
              className={`px-5 py-2.5 rounded-full text-[15px] font-medium transition-all duration-200 ${
                activeCategory === category
                  ? 'bg-[#0066CC] text-white shadow-sm'
                  : 'bg-[#F5F5F7] text-[#1D1D1F] hover:bg-[#E8E8ED]'
              }`}
            >
              {category}
            </button>
          ))}
        </motion.div>

        {/* FAQ Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-8 max-w-5xl mx-auto">
          <AnimatePresence mode="popLayout">
            {filteredFaqs.map((faq, i) => (
              <motion.div
                layout
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{ duration: 0.3 }}
                key={faq.id}
                className="bg-white rounded-[24px] border border-black/[0.04] shadow-[0_2px_10px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_30px_rgba(0,0,0,0.04)] transition-shadow duration-300 overflow-hidden"
              >
                <button
                  onClick={() => setExpandedId(expandedId === faq.id ? null : faq.id)}
                  className="w-full flex items-center justify-between p-6 md:p-8 text-left focus:outline-none"
                >
                  <span className="text-[17px] font-semibold tracking-tight text-[#1D1D1F] pr-4">
                    {faq.question}
                  </span>
                  <motion.div
                    animate={{ rotate: expandedId === faq.id ? 180 : 0 }}
                    transition={{ duration: 0.3, ease: 'easeInOut' }}
                    className="flex-shrink-0 w-8 h-8 rounded-full bg-[#F5F5F7] flex items-center justify-center text-[#1D1D1F]"
                  >
                    {expandedId === faq.id ? (
                      <Minus className="w-4 h-4" />
                    ) : (
                      <Plus className="w-4 h-4" />
                    )}
                  </motion.div>
                </button>
                <AnimatePresence>
                  {expandedId === faq.id && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.3, ease: 'easeInOut' }}
                    >
                      <div className="px-6 md:px-8 pb-6 md:pb-8 pt-0">
                        <p className="text-[15px] text-[#6E6E73] leading-relaxed">
                          {faq.answer}
                        </p>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
}

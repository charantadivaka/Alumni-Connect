'use strict';

jest.mock('../../models/User');

const mockState = {
    esClient: null,
};
jest.mock('../../config/elasticsearch', () => ({
    getEsClient: () => mockState.esClient,
}));

const User = require('../../models/User');
const matchService = require('../../modules/match/match.service');

const makePopulateSelectLean = (result) => ({
    populate: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(result),
        }),
    }),
});

describe('College-Scoped ES Alumni Search & Weighted Scoring Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockState.esClient = null;
    });

    it('buildEsQuery scopes by college, Verified status, non-suspended, graduationYear, and weighted function_score', () => {
        const student = {
            _id: 'stu_1',
            skills: ['React', 'Node.js'],
            careerInterests: ['FinTech'],
            department: 'CSE',
        };

        const query = matchService.buildEsQuery({
            collegeId: 'col_42',
            excludeUserId: 'stu_1',
            query: { search: 'Staff', industry: 'FinTech', availability: 'true', skill: 'React', graduationYear: '2020' },
            student,
        });

        expect(query.function_score.query.bool.filter).toEqual(
            expect.arrayContaining([
                { term: { role: 'alumni' } },
                { term: { verificationStatus: 'Verified' } },
                { term: { isSuspended: false } },
                { term: { college: 'col_42' } },
                { term: { 'industry.keyword': { value: 'FinTech', case_insensitive: true } } },
                { term: { mentorshipAvailability: 'Available' } },
                { term: { 'skills.keyword': { value: 'React', case_insensitive: true } } },
                { term: { graduationYear: 2020 } },
            ])
        );
        expect(query.function_score.query.bool.must_not).toEqual([{ ids: { values: ['stu_1'] } }]);
        expect(query.function_score.score_mode).toBe('sum');
        expect(query.function_score.boost_mode).toBe('sum');
        expect(query.function_score.functions).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    weight: 3,
                    filter: {
                        bool: {
                            should: expect.arrayContaining([
                                { term: { 'skills.keyword': { value: 'react', case_insensitive: true } } },
                                { term: { 'skills.keyword': { value: 'reactjs', case_insensitive: true } } },
                            ]),
                            minimum_should_match: 1,
                        },
                    },
                }),
                { filter: { term: { 'industry.keyword': { value: 'FinTech', case_insensitive: true } } }, weight: 5 },
                { filter: { term: { 'careerInterests.keyword': { value: 'FinTech', case_insensitive: true } } }, weight: 3 },
                { filter: { terms: { mentorshipAvailability: ['Available', 'Limited'] } }, weight: 2 },
                { filter: { term: { 'department.keyword': { value: 'CSE', case_insensitive: true } } }, weight: 1 },
            ])
        );
    });

    it('getMatches uses paginated ES results, preserves ES rank order, and reports exact total', async () => {
        const studentDoc = {
            _id: 'stu_1',
            college: { _id: 'col_42', name: 'MIT' },
            skills: ['React'],
            careerInterests: ['AI'],
            department: 'CSE',
        };
        User.findById.mockReturnValue({
            populate: jest.fn().mockResolvedValue(studentDoc),
        });

        mockState.esClient = {
            search: jest.fn().mockResolvedValue({
                hits: {
                    total: { value: 120 },
                    hits: [{ _id: 'alum_2' }, { _id: 'alum_1' }],
                },
            }),
        };

        const mongoDocs = [
            { _id: 'alum_1', name: 'Alum One', skills: [], industry: '', mentorshipAvailability: 'Fully Booked' },
            { _id: 'alum_2', name: 'Alum Two', skills: ['React'], industry: 'AI', mentorshipAvailability: 'Available' },
        ];
        User.find.mockReturnValue(makePopulateSelectLean(mongoDocs));

        const res = await matchService.getMatches({ _id: 'stu_1' }, { page: '2', limit: '2' });

        expect(mockState.esClient.search).toHaveBeenCalledWith(
            expect.objectContaining({
                index: 'users',
                body: expect.objectContaining({
                    from: 2,
                    size: 2,
                    track_total_hits: true,
                }),
            })
        );
        expect(res.total).toBe(120);
        expect(res.totalPages).toBe(60);
        expect(res.alumni.map((a) => a._id)).toEqual(['alum_2', 'alum_1']);
        expect(res.alumni[0].matchScore).toBe(10); // 3 (skill) + 5 (industry) + 2 (avail)
    });

    it('getDirectory falls back cleanly to MongoDB with sorting, graduationYear filter, and full fields if ES errors', async () => {
        const requesterDoc = {
            _id: 'stu_1',
            role: 'student',
            college: { _id: 'col_42', name: 'MIT' },
        };
        User.findById.mockReturnValue({
            populate: jest.fn().mockResolvedValue(requesterDoc),
        });

        mockState.esClient = {
            search: jest.fn().mockRejectedValue(new Error('ES timeout')),
        };

        const limitMock = jest.fn().mockResolvedValue([{ _id: 'alum_fallback', name: 'Fallback Alumni' }]);
        const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
        const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
        const selectMock = jest.fn().mockReturnValue({ sort: sortMock });

        User.countDocuments.mockResolvedValue(1);
        User.find.mockReturnValue({
            populate: jest.fn().mockReturnValue({
                select: selectMock,
            }),
        });

        const res = await matchService.getDirectory(
            { _id: 'stu_1' },
            { search: 'Fallback', graduationYear: '2019', sort: 'mostMentored', page: '1', limit: '10' }
        );
        expect(res.total).toBe(1);
        expect(res.alumni[0]._id).toBe('alum_fallback');
        expect(User.find).toHaveBeenCalledWith(expect.objectContaining({ graduationYear: 2019 }));
        expect(selectMock).toHaveBeenCalledWith(expect.stringContaining('yearsOfExperience'));
        expect(selectMock).toHaveBeenCalledWith(expect.stringContaining('createdAt'));
        expect(sortMock).toHaveBeenCalledWith({ mentorshipsCount: -1, createdAt: -1 });
    });

    it('getMatches falls back to MongoDB $facet aggregation when ES is disabled and paginates beyond 500', async () => {
        const studentDoc = {
            _id: 'stu_1',
            college: { _id: 'col_42', name: 'MIT' },
            skills: ['JS'],
            careerInterests: ['AI'],
            department: 'CSE',
        };
        User.findById.mockReturnValue({
            populate: jest.fn().mockResolvedValue(studentDoc),
        });

        User.aggregate.mockResolvedValue([
            {
                metadata: [{ total: 650 }],
                data: [{ _id: 'alum_601', name: 'Alumni 601', matchScore: 8 }],
            },
        ]);

        const res = await matchService.getMatches({ _id: 'stu_1' }, { page: '61', limit: '10' });
        expect(User.aggregate).toHaveBeenCalledTimes(1);
        expect(res.total).toBe(650);
        expect(res.totalPages).toBe(65);
        expect(res.alumni).toEqual([{ _id: 'alum_601', name: 'Alumni 601', matchScore: 8 }]);
    });
});
